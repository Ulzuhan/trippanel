package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"github.com/Ulzuhan/trippanel/internal/domain"
)

type accountBrowser struct {
	client       *http.Client
	base, access string
}

func (b accountBrowser) call(path string, body any, want int) object {
	return request(b.client, b.base+path, body, "", want)
}
func (b accountBrowser) marker() string {
	m := text(b.call("/api/session", nil, 200)["viewSession"])
	must(m != "", "Falta la marca de sesión")
	return m
}

func (l *lab) testAuth() {
	server := httptest.NewUnstartedServer(nil)
	base := "http://" + server.Listener.Addr().String()
	redirect := base + callback
	registration := l.register(redirect)
	id, credential := text(registration["client_id"]), text(registration["client_secret"])
	mcpRedirect := base + "/test-client"
	for k, v := range map[string]string{"TRIPPANEL_AUTH_MODE": "account", "TRIPPANEL_OIDC_ISSUER": l.issuer,
		"TRIPPANEL_OIDC_CLIENT_ID": id, "TRIPPANEL_OIDC_CLIENT_SECRET": credential, "TRIPPANEL_OIDC_REDIRECT_URI": redirect,
		"TRIPPANEL_OIDC_INTERNAL_BASE": l.auth, "TRIPPANEL_OIDC_REQUIRED_GROUP": "trippanel", "TRIPPANEL_MCP_CLIENTS": string(jsonData(object{"lector": mcpRedirect}))} {
		check(os.Setenv(k, v))
	}
	app, err := domain.NewApp(filepath.Join(l.dir, "trip.db"))
	check(err)
	defer app.DB.Close()
	server.Config.Handler = app
	server.Start()
	defer server.Close()
	approve := func(start, access string) string {
		chosen := l.auth + urlOf(start).RequestURI()
		next := text(request(local, chosen, nil, "", 302)["url"])
		if !strings.HasPrefix(next, redirect+"?") {
			authorization := urlOf(next).Query().Get("authorization_id")
			must(authorization != "", "Falta autorización")
			endpoint := l.auth + "/oauth/authorizations/" + url.PathEscape(authorization)
			detail := request(local, endpoint, nil, access, 200)
			next = text(detail["redirect_url"])
			if next == "" {
				must(detail["client"].(object)["id"] == id, "Cliente distinto en el consentimiento")
				next = text(request(local, endpoint+"/consent", object{"action": "approve"}, access, 200)["redirect_url"])
			}
		}
		must(strings.HasPrefix(next, redirect+"?"), "Destino distinto del registrado")
		return strings.TrimPrefix(next, base)
	}
	signin := func(email string, status int) accountBrowser {
		jar, err := cookiejar.New(nil)
		check(err)
		client := *local
		client.Jar = jar
		access := request(local, l.auth+"/signup", object{"email": email, "password": secret(24)}, "", 200)
		b := accountBrowser{&client, base, text(access["access_token"])}
		login := b.call("/api/auth/login", object{}, 200)
		b.call(approve(text(login["url"]), b.access), nil, status)
		return b
	}
	member := signin("miembro@example.com", 303)
	trip := text(member.call("/api/demo", object{}, 200)["id"])
	path := "/api/trips/" + trip
	must(len(member.call("/api/session", object{}, 200)["trips"].([]any)) == 1, "Viaje de ejemplo ausente")
	authorize := func(start object) url.Values {
		marker := member.marker()
		out := member.call(approve(text(start["url"]), member.access), nil, 303)
		must(marker == member.marker(), "La delegación reemplazó la sesión web")
		return urlOf(text(out["url"])).Query()
	}
	delegate := func() object {
		next := authorize(member.call(path+"/credentials", object{"label": "agenda", "scopes": []string{"read"}}, 200))
		return member.call(path+"/credentials/"+next.Get("asistente")+"/token", object{}, 200)
	}
	oauth := func() object {
		public := request(local, base+"/oauth/register", object{"redirect_uris": []string{mcpRedirect}}, "", 201)
		verifier, state := secret(48), secret(16)
		challenge := sha256.Sum256([]byte(verifier))
		query := url.Values{"client_id": {text(public["client_id"])}, "redirect_uri": {mcpRedirect}, "resource": {base + "/mcp"},
			"response_type": {"code"}, "scope": {"read contribute review"}, "state": {state}, "code_challenge_method": {"S256"},
			"code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])}}
		authPath := "/oauth/authorize?" + query.Encode()
		page := text(member.call(authPath, nil, 200)["html"])
		confirm := regexp.MustCompile(`data-confirm="([^"]+)"`).FindStringSubmatch(page)
		must(len(confirm) == 2, "Falta el consentimiento")
		next := authorize(member.call(authPath, object{"trip": trip, "allow": "yes", "confirm": confirm[1], "scopes": []string{"read"}}, 200))
		must(next.Get("state") == state && next.Get("iss") == base, "El consentimiento no corresponde al cliente")
		form := url.Values{"client_id": query["client_id"], "redirect_uri": query["redirect_uri"], "resource": query["resource"],
			"grant_type": {"authorization_code"}, "code": {next.Get("code")}, "code_verifier": {verifier}}
		token := request(local, base+"/oauth/token", form, "", 200)
		must(token["scope"] == "read" && token["refresh_token"] == nil && token["expires_in"] == float64(3600), "Ámbito o vigencia de OAuth incorrectos")
		entries := member.call(path+"/credentials", nil, 200)["credentials"].([]any)
		must(len(entries) == 1, "Conexión MCP ausente")
		grant := entries[0].(object)
		must(grant["kind"] == "oauth" && string(jsonData(grant["effectiveScopes"])) == `["read"]`, "Permisos efectivos incorrectos")
		return object{"id": grant["id"], "token": token["access_token"]}
	}
	tools := func(key object, status int) {
		reply := request(local, base+"/mcp", object{"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": object{}}, text(key["token"]), status)
		if status == 200 {
			names := []string{}
			for _, item := range reply["result"].(object)["tools"].([]any) {
				names = append(names, text(item.(object)["name"]))
			}
			slices.Sort(names)
			must(slices.Equal(names, []string{"get_changes", "get_itinerary", "list_trips"}), "El asistente de lectura obtuvo permisos distintos")
		}
	}
	// Validate the on-disk envelope independently using only this run's
	// synthetic credentials. Never print the plaintext or the response.
	stale := func(key object) string {
		var sealed []byte
		check(app.DB.QueryRow("UPDATE assistant_credentials SET renewed=unixepoch()-901 WHERE id=? RETURNING sealed", key["id"]).Scan(&sealed))
		raw, err := hkdf.Key(sha256.New, []byte(credential), nil, "trippanel/assistant-grant/v1", 32)
		check(err)
		block, err := aes.NewCipher(raw)
		check(err)
		aead, err := cipher.NewGCMWithRandomNonce(block)
		check(err)
		aad := []byte(fmt.Sprintf("[%q, %q]", key["id"], app.Auth.Binding))
		refresh, err := aead.Open(nil, nil, sealed, aad)
		check(err)
		return string(refresh)
	}
	checkRevoked := func(key object, refresh string, suspended bool) {
		// Local revocation must stand on its own, before any action in Account.
		var retained, live int
		check(app.DB.QueryRow("SELECT count(*), count(sealed) FROM assistant_credentials WHERE id=?", key["id"]).Scan(&retained, &live))
		must(live == 0 && ((suspended && retained == 1) || (!suspended && retained == 0)), "La credencial aún conserva su concesión o su estado es incorrecto")
		must(member.call("/api/session", object{}, 200)["authenticated"] == true, "Se cerró la sesión web")
		if l.revokeInAccount {
			// GoTrue >= 2.198 limits logout to user sessions. Exercise the
			// separate, user-initiated action in Account on this disposable
			// client only. Never use an assistant token or a service role here.
			req, err := http.NewRequest(http.MethodDelete, l.auth+"/user/oauth/grants?client_id="+url.QueryEscape(id), nil)
			check(err)
			req.Header.Set("Authorization", "Bearer "+member.access)
			res, err := local.Do(req)
			check(err)
			res.Body.Close()
			must(res.StatusCode == http.StatusNoContent, fmt.Sprintf("Account no retiró la concesión del cliente de prueba (HTTP %d)", res.StatusCode))
			fmt.Println("Account · su titular retiró la concesión tras verificar el cierre local.")
		}
		request(local, l.auth+"/oauth/token", url.Values{"grant_type": {"refresh_token"}, "client_id": {id}, "client_secret": {credential}, "refresh_token": {refresh}}, "", 400)
	}
	for _, scenario := range []struct {
		name, prefix string
		issue        func() object
	}{{"OAuth MCP con PKCE", "/api", oauth}, {"clave manual", path, delegate}} {
		revoke := func(key object) object {
			result := member.call(scenario.prefix+"/credentials/"+text(key["id"])+"/revoke", object{}, 200)
			if l.revokeInAccount {
				must(result["provider"] == "unconfirmed", "No se debe anunciar el cierre en Account sin confirmación")
			}
			return result
		}
		key := scenario.issue()
		tools(key, 200)
		first := stale(key)
		tools(key, 200)
		current := stale(key)
		must(first != "" && current != "" && first != current, "Account no rotó la concesión")
		result := revoke(key)
		if !l.revokeInAccount {
			must(result["provider"] == "closed", "Falta la confirmación de cierre individual en Account")
		}
		tools(key, 401)
		checkRevoked(key, current, false)
		key = scenario.issue()
		tools(key, 200)
		current = stale(key)
		l.group("nadie@example.com")
		tools(key, 401)
		list := member.call(path+"/credentials", nil, 200)["credentials"].([]any)
		must(len(list) == 1 && list[0].(object)["status"] == "suspended", "Falta suspensión por pérdida de grupo")
		checkRevoked(key, current, true)
		l.group("miembro@example.com")
		tools(key, 401)
		revoke(key)
		fmt.Printf("GoTrue · %s, lectura, renovación, revocación y pérdida de grupo verificadas.\n", scenario.name)
	}
	guest := signin("lector@example.com", 403)
	guest.call("/api/demo", object{}, 401)
	member.call("/api/auth/logout", object{}, 200)
	must(member.call("/api/session", object{}, 200)["authenticated"] == false, "Sesión web sin cerrar")
	fmt.Println("GoTrue · consentimiento, ES256, grupo permitido y denegado y cierre de sesión verificados.")
}
