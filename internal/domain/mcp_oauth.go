package domain

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"html"
	"maps"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

const (
	mcpResourceRoot = "/.well-known/oauth-protected-resource"
	mcpResource     = mcpResourceRoot + "/mcp"
	mcpMetadata     = "/.well-known/oauth-authorization-server"
	mcpAuthorize    = "/oauth/authorize"
	mcpToken        = "/oauth/token"
	mcpRegister     = "/oauth/register"
	consentPrefix   = "mcp-consent:"
)

var (
	mcpClientName = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,60}$`)
	mcpVerifier   = regexp.MustCompile(`^[a-zA-Z0-9._~-]{43,128}$`)
	mcpChallenge  = regexp.MustCompile(`^[a-zA-Z0-9_-]{43}$`)
)

func mcpClients() (map[string]string, error) {
	clients := map[string]string{}
	raw, present := os.LookupEnv("TRIPPANEL_MCP_CLIENTS")
	if !present {
		return clients, nil
	}
	data := authObject([]byte(raw))
	if data == nil {
		return nil, errors.New("TRIPPANEL_MCP_CLIENTS debe ser un objeto JSON sin claves repetidas.")
	}
	for k, v := range data {
		uri, ok := v.(string)
		u, err := authURL(uri, false)
		if !ok || err != nil || !mcpClientName.MatchString(k) || utf8.RuneCountInString(uri) != len(uri) || strings.Contains(uri, "*") || u.Path == "" {
			return nil, errors.New("Comprueba el nombre y el retorno de cada cliente MCP.")
		}
		clients[k] = uri
	}
	return clients, nil
}

func (q *Request) mcpOrigin() string {
	if origin := q.App.Auth.Origin; origin != "" {
		return origin
	}
	return "http://" + q.R.Host
}

func (q *Request) activeRegistration(row M, principal string) bool {
	client, ok := q.registration(str(row["client"]))
	return ok && (client.owner == "" || client.owner == principal) && row["redirect"] == client.redirect && row["resource"] == q.mcpOrigin()+"/mcp"
}

func (q *Request) oauthError(code string, status int) M {
	q.Status = status
	return M{"error": code}
}

func oauthScopes(values map[string]string) []string {
	s, present := values["scope"]
	if !present {
		return []string{"read"}
	}
	scopes := strings.Fields(s)
	for _, scope := range scopes {
		if !slices.Contains(roleScopes["reviewer"], scope) {
			return nil
		}
	}
	slices.Sort(scopes)
	return slices.Compact(scopes)
}

func (q *Request) registerClient(data M) M {
	invalid := func() M { return q.oauthError("invalid_client_metadata", 400) }
	badURI := func() M { return q.oauthError("invalid_redirect_uri", 400) }
	callbacks := arr(data["redirect_uris"])
	if len(callbacks) != 1 {
		return badURI()
	}
	name := ""
	for k, v := range q.App.Auth.clients {
		if callbacks[0] == v {
			if name != "" {
				return badURI()
			}
			name = k
		}
	}
	if name == "" {
		return badURI()
	}
	for _, k := range []string{"client_id", "client_secret", "client_assertion", "software_statement"} {
		if _, present := data[k]; present {
			return invalid()
		}
	}
	if auth, present := data["token_endpoint_auth_method"]; present && auth != "none" {
		return invalid()
	}
	if response, present := data["response_types"]; present {
		list := arr(response)
		if len(list) != 1 || list[0] != "code" {
			return invalid()
		}
	}
	if grants, present := data["grant_types"]; present {
		list := arr(grants)
		if !(len(list) == 1 && list[0] == "authorization_code" || len(list) == 2 && (list[0] == "authorization_code" && list[1] == "refresh_token" || list[1] == "authorization_code" && list[0] == "refresh_token")) {
			return invalid()
		}
	}
	scope := "read"
	if s, present := data["scope"]; present {
		scope, _ = s.(string)
	}
	scopes := oauthScopes(map[string]string{"scope": scope})
	if len(scopes) == 0 {
		return invalid()
	}
	q.Status = http.StatusCreated
	return M{"client_id": name, "redirect_uris": []string{q.App.Auth.clients[name]}, "scope": strings.Join(scopes, " "),
		"token_endpoint_auth_method": "none", "response_types": []string{"code"}, "grant_types": []string{"authorization_code"}}
}

// Reject duplicate parameters before choosing a consent form, resource or callback.
func mcpParams(raw string) map[string]string {
	if len(raw) == 0 || len(raw) > 8192 || strings.Count(raw, "&") >= 16 {
		return nil
	}
	values := map[string]string{}
	for part := range strings.SplitSeq(raw, "&") {
		key, value, ok := strings.Cut(part, "=")
		if !ok {
			return nil
		}
		k, e1 := url.QueryUnescape(key)
		v, e2 := url.QueryUnescape(value)
		if e1 != nil || e2 != nil || !utf8.ValidString(k) || !utf8.ValidString(v) {
			return nil
		}
		if _, duplicate := values[k]; duplicate {
			return nil
		}
		values[k] = v
	}
	return values
}

func (q *Request) validAuthorization(v map[string]string, principal string) bool {
	client, ok := q.registration(v["client_id"])
	return ok && (principal == "" || client.owner == "" || principal == client.owner) && client.redirect == v["redirect_uri"] && v["response_type"] == "code" && v["resource"] == q.mcpOrigin()+"/mcp" &&
		v["code_challenge_method"] == "S256" && mcpChallenge.MatchString(v["code_challenge"]) && boundedAuth(v["state"], 1024) && len(oauthScopes(v)) != 0
}

func authorizationRedirect(query map[string]string, k, value string) string {
	return query["redirect_uri"] + "?" + url.Values{k: {value}, "state": {query["state"]}, "iss": {strings.TrimSuffix(query["resource"], "/mcp")}}.Encode()
}

func (q *Request) issueCode(query map[string]string, id string) string {
	code := key()
	// No manual pickup is possible, even while the code remains unredeemed.
	q.Exec("UPDATE assistant_credentials SET secret=?,expires=unixepoch()+90 WHERE id=?", digest(key()), id)
	q.Exec("INSERT INTO mcp_grants VALUES(?,?,?,?,?,?,unixepoch()+90)", id, query["client_id"], query["redirect_uri"], query["resource"], query["code_challenge"], digest(code))
	return authorizationRedirect(query, "code", code)
}

func (q *Request) redeemCode(v map[string]string) M {
	if v["grant_type"] != "authorization_code" {
		return q.oauthError("unsupported_grant_type", 400)
	}
	client := v["client_id"]
	if _, ok := q.registration(client); !ok {
		return q.oauthError("invalid_client", 400)
	}
	for _, k := range []string{"client_secret", "client_assertion", "client_assertion_type"} {
		if _, bad := v[k]; bad {
			return q.oauthError("invalid_client", 400)
		}
	}
	badGrant := func() M { return q.oauthError("invalid_grant", 400) }
	if !mcpVerifier.MatchString(v["code_verifier"]) {
		return badGrant()
	}
	row := q.One(`SELECT g.*,c.scopes,c.principal,m.role FROM mcp_grants g
		JOIN assistant_credentials c ON c.id=g.credential JOIN members m ON c.trip=m.trip AND m.session=c.principal
		WHERE g.code=? AND g.expires>unixepoch() AND c.expires>unixepoch() AND c.binding=? AND c.suspended IS NULL`,
		digest(v["code"]), q.App.Auth.Binding)
	if row == nil || row["client"] != client || !q.activeRegistration(row, str(row["principal"])) || row["redirect"] != v["redirect_uri"] || row["resource"] != v["resource"] ||
		!hmac.Equal([]byte(s256(v["code_verifier"])), []byte(str(row["challenge"]))) {
		return badGrant()
	}
	scopes := credentialScopes(row)
	if !slices.Equal(scopes, intersectScopes(scopes, roleScopes[str(row["role"])])) {
		return badGrant()
	}
	token := "tpo_" + key()
	const lifetime = 3600
	q.Exec("UPDATE mcp_grants SET code=NULL WHERE credential=?", row["credential"])
	q.Exec("UPDATE assistant_credentials SET secret=?,expires=unixepoch()+? WHERE id=?", digest(token), lifetime, row["credential"])
	return M{"access_token": token, "token_type": "Bearer", "expires_in": lifetime, "scope": strings.Join(scopes, " ")}
}

func (q *Request) consentProof(query map[string]string) string {
	cookie := "tp_session"
	if a := q.App.Auth; a.Origin != "" {
		cookie = a.cookieName("account")
	}
	fields := []string{}
	for _, k := range slices.Sorted(maps.Keys(query)) {
		fields = append(fields, canonicalASCII(k)+": "+canonicalASCII(query[k]))
	}
	mac := hmac.New(sha256.New, []byte(q.authCookie(cookie)))
	mac.Write([]byte("{" + strings.Join(fields, ", ") + "}"))
	return hex.EncodeToString(mac.Sum(nil))
}

func consentURL(query map[string]string, retry bool) string {
	values := url.Values{}
	for k, v := range query {
		values.Set(k, v)
	}
	if retry {
		values.Set("retry", "1")
	}
	return mcpAuthorize + "?" + values.Encode()
}

func (q *Request) consentPage(query map[string]string, principal string, client oauthRegistration) any {
	scopes := oauthScopes(query)
	trips := []M{}
	if principal != "" {
		for _, row := range q.Rows(`SELECT t.id,t.title,t.day,t.demo,m.role,m.name FROM trips t JOIN members m
			ON m.trip=t.id WHERE m.session=? ORDER BY t.rowid DESC`, principal) {
			allowed := roleScopes[str(row["role"])]
			if len(intersectScopes(scopes, allowed)) == 0 {
				continue
			}
			delete(row, "role")
			row["demo"] = truth(row["demo"])
			row["allowed"] = allowed
			trips = append(trips, row)
		}
	}
	proof := q.consentProof(query)
	props := M{"client": query["client_id"], "redirect": query["redirect_uri"], "confirm": proof, "provider": q.App.Auth.Origin != "",
		"signedIn": principal != "", "scopes": scopes, "trips": trips, "retryUrl": ""}
	if client.owner != "" {
		props["personal"] = true
		if principal != "" {
			props["client"] = client.label
		}
	}
	if _, retry := query["retry"]; !retry {
		props["retryUrl"] = consentURL(query, true)
	}
	title := "Conectar asistente"
	if q.Lang == "en" {
		title = "Connect assistant"
	}
	page := `<!doctype html><html lang="` + html.EscapeString(q.Lang) + `"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
	<title>` + title + ` · TripPanel</title><link rel="stylesheet" href="/style.css"><script type="module" src="/mcp-consent.js"></script></head>
	<body><div id="consent" data-confirm="` + proof + `" data-props="` + html.EscapeString(jsonText(props)) + `"></div></body></html>`
	return q.File([]byte(page), "text/html; charset=utf-8", "")
}

func (q *Request) authorizeClient(query map[string]string) any {
	principal := q.currentPrincipal()
	if !q.validAuthorization(query, principal) {
		if !q.Write && strings.Contains(q.R.Header.Get("Accept"), "text/html") {
			q.Status = http.StatusBadRequest
			// Don't echo the supplied client, account or redirect on errors.
			title := html.EscapeString(q.t("No se pudo conectar el asistente"))
			message := q.t("Entra en TripPanel con la cuenta que registró el asistente. Comprueba el identificador y la dirección de retorno e inicia la conexión de nuevo.")
			page := fmt.Sprintf(`<!doctype html><html lang="%s"><meta charset="utf-8">
				<meta name="viewport" content="width=device-width,initial-scale=1">
				<title>%s · TripPanel</title><link rel="stylesheet" href="/style.css">
				<main class="panel stack mcp-consent"><h1>%s</h1><p>%s</p><a href="/">%s</a></main></html>`,
				html.EscapeString(q.Lang), title, title, html.EscapeString(message), html.EscapeString(q.t("Volver a TripPanel")))
			return q.File([]byte(page), "text/html; charset=utf-8", "")
		}
		return q.oauthError("invalid_request", 400)
	}
	client, _ := q.registration(query["client_id"])
	if !q.Write {
		return q.consentPage(query, principal, client)
	}
	if q.R.Header.Get("Origin") != q.mcpOrigin() || len(q.R.Header.Values("Origin")) != 1 {
		return q.oauthError("invalid_request", 403)
	}
	d := q.ReadJSON()
	if d["allow"] == "no" {
		if client.owner != "" && principal == "" {
			return M{"url": "/"}
		}
		return M{"url": authorizationRedirect(query, "error", "access_denied")}
	}
	if d["allow"] == "login" && q.App.Auth.Origin != "" {
		return M{"url": q.startAccount(consentURL(query, false), nil)}
	}
	if d["allow"] != "yes" || !hmac.Equal([]byte(str(d["confirm"])), []byte(q.consentProof(query))) {
		return q.oauthError("invalid_request", 403)
	}
	q.Session = q.AuthSession(false)
	q.SelectTrip(field(d, "trip", 100, true))
	if _, ok := d["scopes"]; !ok {
		d["scopes"] = []string{"read"}
	}
	label, scopes := requestedScopes(M{"label": "OAuth · " + client.label, "scopes": d["scopes"]}, intersectScopes(roleScopes[str(q.Member["role"])], oauthScopes(query)))
	q.Exec("DELETE FROM assistant_credentials WHERE id IN (SELECT credential FROM mcp_grants) AND expires<=unixepoch()")
	if q.App.Auth.Origin != "" {
		return M{"url": q.startAccount(consentPrefix+jsonText(query), M{"trip": q.Trip, "label": label, "scopes": scopes})}
	}
	id := str(q.issueLocal(q.Trip, label, scopes)["id"])
	return M{"url": q.issueCode(query, id)}
}

func (q *Request) oauthRoute(path string) any {
	base := q.mcpOrigin()
	if !q.Write {
		switch path {
		case mcpResource, mcpResourceRoot:
			return M{"resource": base + "/mcp", "authorization_servers": []string{base}, "bearer_methods_supported": []string{"header"}, "scopes_supported": roleScopes["reviewer"]}
		case mcpMetadata:
			return M{"issuer": base, "authorization_endpoint": base + mcpAuthorize, "token_endpoint": base + mcpToken,
				"registration_endpoint": base + mcpRegister, "response_types_supported": []string{"code"}, "grant_types_supported": []string{"authorization_code"},
				"token_endpoint_auth_methods_supported": []string{"none"}, "code_challenge_methods_supported": []string{"S256"},
				"scopes_supported": roleScopes["reviewer"], "authorization_response_iss_parameter_supported": true}
		}
	}
	if path == mcpAuthorize {
		return q.authorizeClient(mcpParams(q.R.URL.RawQuery))
	}
	if q.Write && (path == mcpRegister || path == mcpToken) {
		if len(q.R.Header.Values("Authorization")) > 0 {
			return q.oauthError("invalid_client", 400)
		}
		if path == mcpRegister {
			body := authObject(authBody(q.R, "application/json", 8192))
			if body != nil {
				return q.registerClient(body)
			}
		} else {
			v := mcpParams(string(authBody(q.R, "application/x-www-form-urlencoded", 8192)))
			if len(v) > 0 {
				return q.redeemCode(v)
			}
		}
	}
	return q.oauthError("invalid_request", 400)
}
