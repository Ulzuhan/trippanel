package domain

import (
	"crypto/hmac"
	"database/sql"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

func (a *Auth) cookieName(name string) string {
	if strings.HasPrefix(a.Origin, "https://") {
		return "__Host-tp_" + name
	}
	return "tp_dev_" + name
}

func (q *Request) authCookie(name string) string {
	c := q.R.CookiesNamed(name)
	if len(c) != 1 {
		return ""
	}
	return c[0].Value
}

func (q *Request) setAccountCookie(name, token string, ttl int) {
	a := q.App.Auth
	if ttl <= 0 {
		ttl = -1
	}
	http.SetCookie(q.W, &http.Cookie{Name: a.cookieName(name), Value: token, Path: "/", MaxAge: ttl, HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: strings.HasPrefix(a.Origin, "https://")})
}

const checkUnavailable = "No se ha podido comprobar la sesión. Inténtalo de nuevo en un momento."

// checkBrowser reads the binding before opening the request's SQLite
// transaction. Never wait for Account with a writer lock. currentPrincipal
// then rechecks the local row inside the transaction, including after Reopen.
func (q *Request) checkBrowser() {
	a := q.App.Auth
	if a == nil || a.checks == nil || a.Origin == "" {
		return
	}
	token := q.authCookie(a.cookieName("account"))
	if token == "" {
		return
	}
	hash := digest(token)
	var sub, sid string
	err := q.App.DB.QueryRowContext(q.R.Context(), `SELECT i.subject, s.sid
      FROM account_sessions s JOIN account_identities i ON i.principal=s.principal AND i.issuer=?
      WHERE s.token=? AND s.binding=? AND s.expires>unixepoch()`, a.issuer, hash, a.Binding).Scan(&sub, &sid)
	if errors.Is(err, sql.ErrNoRows) {
		return
	}
	check(err)
	ok, err := a.checks.Check(q.R.Context(), sub, sid)
	if err != nil {
		q.W.Header().Set("Retry-After", "2")
		fail(503, checkUnavailable)
	}
	if ok {
		q.verifiedBrowser = hash
	}
}

func (q *Request) currentPrincipal() string {
	a := q.App.Auth
	if a.Origin != "" {
		token := q.authCookie(a.cookieName("account"))
		if token == "" {
			return ""
		}
		if a.checks != nil && q.verifiedBrowser != digest(token) {
			return ""
		}
		return str(q.One("SELECT principal FROM account_sessions WHERE token=? AND binding=? AND expires>unixepoch()", digest(token), a.Binding)["principal"])
	}
	if token := q.authCookie("tp_session"); token != "" {
		sid := digest(token)
		if q.One("SELECT 1 FROM sessions WHERE id=?", sid) != nil {
			return sid
		}
	}
	return ""
}

func (q *Request) AuthSession(bootstrap bool) string {
	sid := q.currentPrincipal()
	if q.App.Auth.Origin != "" {
		if sid == "" && !bootstrap {
			fail(401, "Inicia sesión con KaiCorp Account.")
		}
		return sid
	}
	if bootstrap {
		token := q.authCookie("tp_session")
		if sid == "" {
			token = key()
			sid = digest(token)
			q.Exec("INSERT INTO sessions VALUES(?)", sid)
		}
		http.SetCookie(q.W, &http.Cookie{Name: "tp_session", Value: token, Path: "/", MaxAge: 30 * 86400, SameSite: http.SameSiteStrictMode, HttpOnly: true})
	}
	if sid == "" {
		fail(401, "Abre TripPanel para iniciar una sesión local.")
	}
	return sid
}

func (q *Request) SessionInfo() M {
	a := q.App.Auth
	result := M{}
	// Stable within one trip account across session renewals. This identifier
	// neither grants access nor identifies the upstream Account subject.
	if q.Session != "" {
		result["deviceProfile"] = digest("device-profile-v1:" + q.Session)
		if q.Write || q.R.URL.Query().Get("device") == "1" {
			result["deviceTrips"] = q.deviceTrips()
		}
	}
	mode := "local"
	if a.Origin != "" {
		mode = "account"
		if q.Session != "" {
			result["viewSession"] = digest("view-session:" + q.authCookie(a.cookieName("account")))
		}
	}
	if q.Write {
		result["mode"] = mode
		result["authenticated"] = q.Session != ""
		result["accountUrl"] = a.AccountURL
	}
	return result
}

func (q *Request) startAccount(continuation string, assistant M) string {
	a := q.App.Auth
	var endpoint string
	q.Reopen(func() { endpoint = a.endpoints()["authorization_endpoint"] })
	if assistant != nil {
		if q.currentPrincipal() != q.Session {
			fail(401, "Inicia sesión con KaiCorp Account.")
		}
		if trip := str(assistant["trip"]); trip != "" {
			q.SelectTrip(trip)
		}
		if !strings.HasPrefix(continuation, consentPrefix) {
			continuation = "assistant:" + continuation
		}
	}
	state, nonce, verifier, browser := authRandom(), authRandom(), authRandom(), authRandom()
	q.Exec("DELETE FROM login_attempts WHERE expires<=unixepoch()")
	q.Exec(`INSERT INTO login_attempts(state,browser,binding,nonce,verifier,continuation,expires)
			VALUES(?,?,?,?,?,?,unixepoch()+600)`, digest(state), digest(browser), a.Binding, nonce, verifier, continuation)
	if assistant != nil {
		q.Exec("INSERT INTO assistant_authorizations VALUES(?,?,?,?,?)", digest(state), q.Session, assistant["trip"], assistant["label"], jsonText(assistant["scopes"]))
	}
	q.setAccountCookie("login", browser, 600)
	return endpoint + "?" + url.Values{
		"response_type": {"code"}, "scope": {"openid"}, "client_id": {a.client}, "redirect_uri": {a.redirect},
		"state": {state}, "nonce": {nonce}, "code_challenge_method": {"S256"}, "code_challenge": {s256(verifier)},
	}.Encode()
}

// Consume the browser-bound state before calling Account. Logout can invalidate
// this attempt while the exchange is in flight, so check it again afterwards.
func (q *Request) finishAccount() string {
	a := q.App.Auth
	params, err := url.ParseQuery(q.R.URL.RawQuery)
	if err != nil || strings.Count(q.R.URL.RawQuery, "&") >= 16 || len(params["state"]) != 1 || len(params["code"]) > 1 {
		fail(400, "Respuesta de acceso no válida.")
	}
	state, browser, code := params.Get("state"), q.authCookie(a.cookieName("login")), params.Get("code")
	if !boundedAuth(state, 512) || !boundedAuth(browser, 512) {
		fail(400, "El intento de acceso ha caducado.")
	}
	pending := q.One("SELECT * FROM login_attempts WHERE state=? AND binding=? AND claimed=0 AND expires>unixepoch()", digest(state), a.Binding)
	if pending == nil || !hmac.Equal([]byte(str(pending["browser"])), []byte(digest(browser))) {
		fail(400, "El intento de acceso no corresponde a este navegador.")
	}
	if row := q.One("UPDATE login_attempts SET claimed=1 WHERE state=? AND claimed=0 RETURNING state", pending["state"]); row == nil {
		fail(400, "El intento de acceso ha caducado.")
	}
	var identity accountIdentity
	q.Reopen(func() {
		if params.Has("error") || !boundedAuth(code, 4096) {
			fail(403, "Account no ha autorizado el acceso.")
		}
		identity = a.exchange(code, pending)
		active, err := a.checks.NewSession(q.R.Context(), identity.sub, identity.sid)
		if err != nil {
			fail(503, checkUnavailable)
		}
		if !active {
			fail(403, "Account ha cerrado esta sesión.")
		}
	})
	assistant := q.One("SELECT * FROM assistant_authorizations WHERE state=?", pending["state"])
	completed := q.One("DELETE FROM login_attempts WHERE state=? AND claimed=1 AND expires>unixepoch() RETURNING state", pending["state"])
	if completed == nil || identity.expires <= time.Now().Unix() {
		fail(403, "El intento de acceso ha finalizado. Vuelve a entrar.")
	}
	if q.One(`SELECT 1 FROM account_revocations WHERE issuer=? AND client=? AND issued>=?
		AND ((subject=? AND sid='') OR (sid<>'' AND sid=? AND (subject='' OR subject=?)))`,
		a.issuer, a.client, identity.issued, identity.sub, identity.sid, identity.sub) != nil {
		fail(403, "Account ha cerrado esta sesión.")
	}
	principal := str(q.One("SELECT principal FROM account_identities WHERE issuer=? AND subject=?", a.issuer, identity.sub)["principal"])
	continuation := str(pending["continuation"])
	// Deleting a trip can remove a pending authorization while the exchange
	// runs. A delegated callback must never become a web login.
	if assistant == nil && (strings.HasPrefix(continuation, consentPrefix) || strings.HasPrefix(continuation, "assistant:")) {
		fail(403, "El intento de acceso ha finalizado. Vuelve a entrar.")
	}
	if assistant != nil {
		if principal == "" || principal != assistant["principal"] || q.currentPrincipal() != principal {
			fail(403, "Account ha acreditado otra cuenta. Entra con la misma cuenta que usas en TripPanel.")
		}
		if identity.refresh == "" {
			fail(503, "Account no ha entregado un acceso renovable. Inténtalo de nuevo.")
		}
		return q.completeAssistant(assistant, identity, continuation)
	}
	if principal == "" {
		principal = "account:" + key()
		q.Exec("INSERT INTO sessions VALUES(?)", principal)
		q.Exec("INSERT INTO account_identities VALUES(?,?,?)", a.issuer, identity.sub, principal)
	}
	token := key()
	q.Exec("DELETE FROM account_sessions WHERE expires<=unixepoch()")
	q.Exec("INSERT INTO account_sessions VALUES(?,?,?,?,?,?)", digest(token), principal, a.Binding, identity.sid, identity.issued, identity.expires)
	q.setAccountCookie("account", token, int(identity.expires-time.Now().Unix()))
	return continuation
}

func authBody(r *http.Request, mimeType string, limit int64) []byte {
	m, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || m != mimeType || r.ContentLength <= 0 || r.ContentLength > limit {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil || int64(len(raw)) != r.ContentLength {
		return nil
	}
	return raw
}

func (q *Request) backchannel() {
	a := q.App.Auth
	if m, _, _ := mime.ParseMediaType(q.R.Header.Get("Content-Type")); m != "application/x-www-form-urlencoded" {
		fail(415, "Se requiere un aviso de Account.")
	}
	raw := string(authBody(q.R, "application/x-www-form-urlencoded", 65536))
	values, err := url.ParseQuery(raw)
	if err != nil || strings.Count(raw, "&") > 1 || len(values["logout_token"]) != 1 {
		fail(400, "Aviso de cierre no válido.")
	}
	var c M
	q.Reopen(func() {
		c = a.claims(values.Get("logout_token"), a.endpoints()["jwks_uri"], a.client, false, "events", "jti")
	})
	sub, sid := str(c["sub"]), str(c["sid"])
	_, nonce := c["nonce"]
	events, _ := c["events"].(M)
	event, ok := events[logoutEvent].(M)
	issued := jwtTime(c, "iat")
	if !boundedAuth(c["jti"], 512) || sub == "" && sid == "" || nonce || !ok || len(event) != 0 || time.Now().Unix()-issued > 300 {
		fail(400, "Aviso de cierre de sesión no válido.")
	}
	for _, k := range []string{"sub", "sid"} {
		if v, present := c[k]; present && v != "" && !boundedAuth(v, 512) {
			fail(400, "Aviso de cierre de sesión no válido.")
		}
	}
	q.Exec("DELETE FROM account_revocations WHERE received<unixepoch()-86400")
	inserted := q.One("INSERT OR IGNORE INTO account_revocations VALUES(?,?,?,?,?,?,unixepoch()) RETURNING jti", a.issuer, a.client, c["jti"], sub, sid, issued)
	if inserted == nil {
		return
	}
	q.Exec(`DELETE FROM account_sessions WHERE binding=? AND issued<=? AND (?='' OR sid=?)
		AND principal IN (SELECT principal FROM account_identities WHERE issuer=? AND (?='' OR subject=?))`, a.Binding, issued, sid, sid, a.issuer, sub, sub)
	q.Exec(`UPDATE assistant_credentials SET suspended='cierre',sealed=NULL
		WHERE binding=? AND suspended IS NULL AND created<=? AND (?='' OR sid=?) AND (?='' OR subject=?)`, a.Binding, issued, sid, sid, sub, sub)
}

var authID = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)

func loginContinuation(d M) string {
	if invite := field(d, "invite", 100, false); invite != "" {
		if len(invite) < 16 || !authID.MatchString(invite) {
			fail(400, "Invitación no válida.")
		}
		return "/#invite=" + invite
	}
	if d["create"] == true {
		return "/?crear=1"
	}
	trip := field(d, "trip", 100, false)
	if trip == "" {
		return "/"
	}
	if !authID.MatchString(trip) {
		fail(400, "Identificador de viaje no válido.")
	}
	next := "/?viaje=" + trip
	if d["view"] == "cambios" || d["changes"] == true {
		next += "&vista=cambios"
	} else if d["view"] == "viaje" {
		next += "&vista=viaje"
	}
	return next
}

func (q *Request) AuthRoute() any {
	path := q.R.URL.Path
	a := q.App.Auth
	if path == "/mcp" {
		return q.mcpRoute()
	}
	if !strings.HasPrefix(path, "/api/auth/") {
		if len(a.clients) == 0 {
			fail(404, "Página no disponible.")
		}
		return q.oauthRoute(path)
	}
	if a.Origin == "" {
		fail(404, "Account no está configurado.")
	}
	switch {
	case q.Write && path == "/api/auth/login":
		return M{"url": q.startAccount(loginContinuation(q.ReadJSON()), nil)}
	case !q.Write && path == accountCallback:
		destination := q.finishAccount()
		q.setAccountCookie("login", "", 0)
		q.W.Header().Set("Location", destination)
		q.Status = http.StatusSeeOther
		return nil
	case q.Write && path == "/api/auth/logout":
		q.ReadJSON()
		q.Exec("DELETE FROM account_sessions WHERE token=? AND binding=?", digest(q.authCookie(a.cookieName("account"))), a.Binding)
		q.Exec("DELETE FROM login_attempts WHERE browser=? AND binding=?", digest(q.authCookie(a.cookieName("login"))), a.Binding)
		q.setAccountCookie("login", "", 0)
		q.setAccountCookie("account", "", 0)
		return M{}
	case q.Write && path == "/api/auth/backchannel":
		q.backchannel()
		return M{}
	}
	fail(404, "Ruta de acceso desconocida.")
	return nil
}
