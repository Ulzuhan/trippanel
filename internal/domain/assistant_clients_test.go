package domain

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

const registerPath = "/api/credentials/clients"
const personalReturn = "https://example.invalid/oauth/callback"

func TestDiscoveryBeforeJSON(t *testing.T) {
	lab := assistantLab(t)
	for _, content := range []string{"", "text/plain", "application/json"} {
		req := httptest.NewRequest("POST", "http://127.0.0.1:8765/mcp", nil)
		if content != "" {
			req.Header.Set("Content-Type", content)
		}
		rec := httptest.NewRecorder()
		lab.app.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized || !strings.Contains(rec.Header().Get("WWW-Authenticate"), "http://127.0.0.1:8765"+mcpResource) {
			t.Fatalf("missing OAuth discovery challenge for %q, status %d", content, rec.Code)
		}
	}
}

func TestSelfServiceGateAndReturn(t *testing.T) {
	t.Setenv("TRIPPANEL_MCP_SELF_SERVICE", "0")
	off := assistantLab(t)
	if _, ok := off.call(t, "/api/credentials", nil, 200)["personalClients"]; ok {
		t.Fatal("unexpected self-service")
	}
	record := M{"label": "Mi asistente", "redirect": personalReturn, "confirmed": true}
	off.call(t, registerPath, record, 404)
	t.Setenv("TRIPPANEL_MCP_SELF_SERVICE", "1")
	lab := assistantLab(t)
	for id, uri := range guidedClients {
		if client := lab.call(t, mcpRegister, M{"redirect_uris": []string{uri}}, 201); client["client_id"] != id {
			t.Fatal(id)
		}
	}
	lab.call(t, registerPath, M{"label": "Demo", "redirect": personalReturn}, 400)
	for _, uri := range []string{
		"https://example.invalid", "http://example.invalid/cb", "https://a.test:0/cb", "https://u:p@a.test/cb",
		"https://a.test/cb?secret=1", "https://a.test/cb#", "https://*.test/cb", "https://a.test/../cb",
		"https://a.test//cb", "https://a.test/%2e%2e/cb", "https://a.test:65536/cb", "https://a.test/cb ",
		"http://localhost/cb", "http://127.0.0.1:8765/cb", guidedClients["codex"], "https://client.invalid/return",
	} {
		lab.call(t, registerPath, M{"label": "Mi asistente", "redirect": uri, "confirmed": true}, 400)
	}
	for _, uri := range []string{"http://127.0.0.1:9234/cb", "http://[::1]:3456/return", "http://localhost:2311/agent/"} {
		lab.call(t, registerPath, M{"label": "Local", "redirect": uri, "confirmed": true}, 200)
	}
	for i := range 7 {
		lab.call(t, registerPath, M{"label": "Asistente", "redirect": personalReturn + strconv.Itoa(i), "confirmed": true}, 200)
	}
	lab.call(t, registerPath, record, 409)
	t.Setenv("TRIPPANEL_MCP_CLIENTS", `{"codex":"https://client.invalid/other"}`)
	if _, err := NewAuth(); err == nil {
		t.Fatal("preset collision ignored")
	}
}

func TestPersonalOAuthIsolation(t *testing.T) {
	t.Setenv("TRIPPANEL_MCP_SELF_SERVICE", "1")
	lab := assistantLab(t)
	other := assistantTest{app: lab.app}
	_, login := other.request("/api/session", M{}, "")
	other.cookie = login.Result().Cookies()[0]
	trip := str(lab.call(t, "/api/demo", M{}, 200)["id"])
	private := str(lab.call(t, "/api/demo", M{}, 200)["id"])
	record := M{"label": "Solo para Ana", "redirect": personalReturn, "confirmed": true}
	client := lab.call(t, registerPath, record, 200)
	id := str(client["id"])
	if id == "" || lab.call(t, registerPath, record, 200)["id"] != id {
		t.Fatal("non-idempotent registration")
	}
	if len(arr(other.call(t, "/api/credentials", nil, 200)["personalClients"])) != 0 {
		t.Fatal("cross-account disclosure")
	}
	if other.call(t, registerPath, record, 200)["id"] == id {
		t.Fatal("client ID shared")
	}
	lab.call(t, mcpRegister, M{"redirect_uris": []string{personalReturn}}, 400)
	remove := registerPath + "/" + id + "/remove"
	other.call(t, remove, M{"confirmed": true}, 404)
	lab.call(t, remove, M{}, 400)
	verifier := authRandom()
	const resource = "http://127.0.0.1:8765/mcp"
	query := url.Values{"response_type": {"code"}, "client_id": {id}, "resource": {resource}, "state": {"state"}, "code_challenge_method": {"S256"}, "code_challenge": {s256(verifier)}, "scope": {"read"}}
	query.Set("redirect_uri", personalReturn+"/")
	lab.call(t, mcpAuthorize+"?"+query.Encode(), nil, 400)
	query.Set("redirect_uri", personalReturn)
	path := mcpAuthorize + "?" + query.Encode()
	other.call(t, path, nil, 400)
	request := httptest.NewRequest("GET", "http://127.0.0.1:8765"+path, nil)
	request.AddCookie(other.cookie)
	request.Header.Set("Accept", "text/html")
	pageError := httptest.NewRecorder()
	lab.app.ServeHTTP(pageError, request)
	if pageError.Code != 400 || pageError.Header().Get("Location") != "" || !strings.Contains(pageError.Body.String(), "Volver a TripPanel") || strings.Contains(pageError.Body.String(), personalReturn) || strings.Contains(pageError.Body.String(), "Solo para Ana") {
		t.Fatal("wrong account should receive a private, actionable error page")
	}
	other.call(t, path, M{"allow": "no"}, 400)
	anon := assistantTest{app: lab.app}
	_, page := anon.request(path, nil, "")
	if strings.Contains(page.Body.String(), "Solo para Ana") {
		t.Fatal("anonymous client disclosure")
	}
	_, page = lab.request(path, nil, "")
	proof := regexp.MustCompile(`data-confirm="([^"]+)"`).FindStringSubmatch(page.Body.String())
	if len(proof) != 2 || !strings.Contains(page.Body.String(), "Solo para Ana") {
		t.Fatal("missing consent details")
	}
	consent := M{"allow": "yes", "scopes": []string{"read"}, "trip": trip, "confirm": proof[1]}
	other.call(t, path, consent, 400)
	issue := func() url.Values {
		u, err := url.Parse(str(lab.call(t, path, consent, 200)["url"]))
		if err != nil || u.Query().Get("code") == "" {
			t.Fatal("no code")
		}
		return url.Values{"grant_type": {"authorization_code"}, "client_id": {id}, "redirect_uri": {personalReturn}, "resource": {resource}, "code": {u.Query().Get("code")}, "code_verifier": {verifier}}
	}
	form := issue()
	token := str(anon.call(t, mcpToken, form, 200)["access_token"])
	anon.call(t, mcpToken, form, 400)
	anon.request("/mcp", M{"jsonrpc": "2.0", "id": 1, "method": "unknown"}, token)
	if obj(arr(lab.call(t, "/api/credentials", nil, 200)["credentials"])[0])["used"] != nil {
		t.Fatal("RPC error counted as verified access")
	}
	call := M{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": M{"name": "list_trips", "arguments": M{}}}
	output, r := anon.request("/mcp", call, token)
	if r.Code != 200 || !strings.Contains(jsonText(output), trip) || strings.Contains(jsonText(output), private) {
		t.Fatal("trip boundary")
	}
	lab.app.Auth.selfService = false
	if _, r := anon.request("/mcp", call, token); r.Code != 401 {
		t.Fatal("disabled access")
	}
	lab.app.Auth.selfService = true
	pending := issue()
	lab.call(t, remove, M{"confirmed": true}, 200)
	anon.call(t, mcpToken, pending, 400)
	lab.call(t, path, consent, 400)
	if _, r := anon.request("/mcp", call, token); r.Code != 401 {
		t.Fatal("token survived removal")
	}
	if len(arr(other.call(t, "/api/credentials", nil, 200)["personalClients"])) != 1 {
		t.Fatal("second user affected")
	}
	if len(arr(lab.call(t, "/api/credentials", nil, 200)["credentials"])) != 0 {
		t.Fatal("dangling credential")
	}
	if lab.call(t, registerPath, record, 200)["id"] == id {
		t.Fatal("recycled personal ID")
	}
}
