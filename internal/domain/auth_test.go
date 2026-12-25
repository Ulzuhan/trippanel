package domain

import (
	"encoding/base64"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
)

func TestExistingAccountBindingAndGrant(t *testing.T) {
	for k, v := range map[string]string{"ISSUER": "https://issuer.example/auth/v1", "CLIENT_ID": "trippanel", "CLIENT_SECRET": "secreto-del-cliente", "REQUIRED_GROUP": "trippanel", "REDIRECT_URI": "https://trip.example/api/auth/callback"} {
		t.Setenv("TRIPPANEL_OIDC_"+k, v)
	}
	t.Setenv("TRIPPANEL_AUTH_MODE", "account")
	a, err := NewAuth()
	if err != nil {
		t.Fatal(err)
	}
	if a.Binding != "cadae4ba23d5260cd56c733d3e9dbbd5da38864c1e5efcfbc8ddba1e96758bfb" {
		t.Fatal("binding has changed")
	}
	// Known envelope from an independent HKDF/AES-GCM implementation.
	sealed, err := base64.StdEncoding.DecodeString("BwcHBwcHBwcHBwcHMQL0NEFqpZcHcmdk25smjIgERyTWl5spGP54x1w9rQNe")
	if err != nil || a.unseal("credencial-a", sealed) != "refresh-de-prueba" || a.unseal("credencial-b", sealed) != "" || a.unseal("credencial-a", sealed[1:]) != "" {
		t.Fatal("credential binding failure")
	}
	t.Setenv("TRIPPANEL_OIDC_REQUIRED_GROUP", "different")
	other, err := NewAuth()
	if err != nil || other.unseal("credencial-a", sealed) != "" {
		t.Fatal("group rotation accepted an old grant")
	}
	t.Setenv("TRIPPANEL_AUTH_MODE", "local")
	if _, err := NewAuth(); err == nil {
		t.Fatal("partial account configuration accepted")
	}
	if got := canonicalASCII(M{"z": "😀", "ñ": "<a>&"}); got != `{"z":"\ud83d\ude00","\u00f1":"<a>&"}` {
		t.Fatal(got)
	}
}

func TestRegistrationValidation(t *testing.T) {
	for _, raw := range []string{`{"demo":"https://a.test/cb","demo":"https://b.test/cb"}`, `{"a":"http://public.example/cb"}`, `{"a":"https://app.example/*"}`, `{"a":"https://app.example/return?x=y"}`, `{"a":"https://user@app.example/return"}`, `{"a":"https://app.example/return#fragment"}`, `null`} {
		t.Setenv("TRIPPANEL_MCP_CLIENTS", raw)
		if _, err := mcpClients(); err == nil {
			t.Fatalf("invalid registration accepted %s", raw)
		}
	}
}

type assistantTest struct {
	app    *App
	cookie *http.Cookie
}

func assistantLab(t *testing.T) assistantTest {
	t.Helper()
	t.Setenv("TRIPPANEL_MCP_CLIENTS", `{"demo":"https://client.invalid/return"}`)
	app, err := NewApp(filepath.Join(t.TempDir(), "assistant.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { app.DB.Close() })
	lab := assistantTest{app: app}
	_, response := lab.request("/api/session", M{}, "")
	lab.cookie = response.Result().Cookies()[0]
	return lab
}

func (lab assistantTest) request(path string, body any, token string) (M, *httptest.ResponseRecorder) {
	const origin = "http://127.0.0.1:8765"
	method, mime, raw := "GET", "application/json", ""
	if body != nil {
		method = "POST"
		if form, ok := body.(url.Values); ok {
			raw = form.Encode()
			mime = "application/x-www-form-urlencoded"
		} else {
			raw = jsonText(body)
		}
	}
	req := httptest.NewRequest(method, origin+path, strings.NewReader(raw))
	if lab.cookie != nil {
		req.AddCookie(lab.cookie)
	}
	req.Header.Set("Content-Type", mime)
	req.Header.Set("Origin", origin)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Accept", "application/json, text/event-stream")
	}
	out := httptest.NewRecorder()
	lab.app.ServeHTTP(out, req)
	return decode(out.Body.Bytes()), out
}
func (lab assistantTest) call(t *testing.T, path string, body any, status int) M {
	t.Helper()
	data, out := lab.request(path, body, "")
	if out.Code != status {
		t.Fatalf("%s: got %d want %d (%s)", path, out.Code, status, out.Body.String())
	}
	return data
}

func TestOAuthRotationPKCEAndConcurrentRedemption(t *testing.T) {
	lab := assistantLab(t)
	id := str(lab.call(t, "/api/demo", M{}, 200)["id"])
	verifier := authRandom()
	const redirect = "https://client.invalid/return"
	const resource = "http://127.0.0.1:8765/mcp"
	query := url.Values{"response_type": {"code"}, "client_id": {"demo"}, "redirect_uri": {redirect}, "resource": {resource}, "state": {"test"}, "code_challenge_method": {"S256"}, "code_challenge": {s256(verifier)}, "scope": {"read review"}}
	path := mcpAuthorize + "?" + query.Encode()
	lab.call(t, path+"&client_id=demo", nil, 400)
	_, page := lab.request(path, nil, "")
	confirm := regexp.MustCompile(`data-confirm="([^"]+)"`).FindStringSubmatch(page.Body.String())
	if len(confirm) != 2 {
		t.Fatal("missing consent")
	}
	consent := M{"allow": "yes", "scopes": []string{"read", "review"}, "confirm": confirm[1], "trip": id}
	wrong := maps.Clone(consent)
	wrong["scopes"] = []string{"delete"}
	lab.call(t, path, wrong, 403)
	second := lab
	second.cookie = &http.Cookie{Name: "tp_session", Value: key()}
	second.call(t, path, consent, 403)
	out := lab.call(t, path, consent, 200)
	callback, err := url.Parse(str(out["url"]))
	if err != nil || callback.Query().Get("state") != "test" || callback.Query().Get("iss") != "http://127.0.0.1:8765" {
		t.Fatal("redirect lost issuer or state")
	}
	form := url.Values{"grant_type": {"authorization_code"}, "client_id": {"demo"}, "redirect_uri": {redirect}, "resource": {resource}, "code": {callback.Query().Get("code")}, "code_verifier": {verifier}}
	for k, v := range map[string]string{"resource": "https://wrong.invalid/mcp", "redirect_uri": "https://wrong.invalid/cb", "client_id": "other", "client_secret": "forbidden", "code_verifier": authRandom()} {
		bad := maps.Clone(form)
		bad.Set(k, v)
		lab.call(t, mcpToken, bad, 400)
	}
	lab.app.Auth.clients["demo"] = "https://client.invalid/new"
	lab.call(t, mcpToken, form, 400)
	lab.app.Auth.clients["demo"] = redirect
	db := lab.app.DB
	if _, err := db.Exec("UPDATE members SET role='viewer' WHERE trip=? AND id='alex'", id); err != nil {
		t.Fatal(err)
	}
	lab.call(t, mcpToken, form, 400)
	if _, err := db.Exec("UPDATE members SET role='reviewer' WHERE trip=? AND id='alex'", id); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	winners := make(chan string, 8)
	for range 8 {
		wg.Go(func() {
			token, r := lab.request(mcpToken, form, "")
			if r.Code == 200 {
				winners <- str(token["access_token"])
			} else if r.Code != 400 {
				t.Errorf("unexpected status %d", r.Code)
			}
		})
	}
	wg.Wait()
	close(winners)
	if len(winners) != 1 {
		t.Fatalf("%d successful code exchanges", len(winners))
	}
	token := <-winners
	tools := M{"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
	initial, r := lab.request("/mcp", tools, token)
	if r.Code != 200 || !strings.Contains(jsonText(initial), "approve_change") {
		t.Fatal("review missing")
	}
	if _, err := db.Exec("UPDATE members SET role='viewer' WHERE trip=? AND id='alex'", id); err != nil {
		t.Fatal(err)
	}
	limited, r := lab.request("/mcp", tools, token)
	if r.Code != 200 || strings.Contains(jsonText(limited), "approve_change") {
		t.Fatal("role downgrade ignored")
	}
	list := func() M { return obj(arr(lab.call(t, "/api/credentials", nil, 200)["credentials"])[0]) }
	if list()["status"] != "limited" {
		t.Fatal("lost limited status")
	}
	// Narrow the OAuth grant to the remaining role. A later promotion may
	// not give review rights back to an already restricted assistant.
	item := list()
	lab.call(t, "/api/trips/"+id+"/credentials/"+str(item["id"])+"/reduce", M{"previous": item["scopes"], "scopes": []string{"read"}, "confirmed": true}, 200)
	if _, err := db.Exec("UPDATE members SET role='reviewer' WHERE trip=? AND id='alex'", id); err != nil {
		t.Fatal(err)
	}
	limited, r = lab.request("/mcp", tools, token)
	if r.Code != 200 || strings.Contains(jsonText(limited), "approve_change") || list()["status"] != "active" {
		t.Fatal("role increase broadened the OAuth grant")
	}
	delete(lab.app.Auth.clients, "demo")
	_, r = lab.request("/mcp", tools, token)
	if r.Code != 401 || list()["recovery"] != "registration" {
		t.Fatal("client removal ignored")
	}
	lab.app.Auth.clients["demo"] = redirect
	if _, err := db.Exec("UPDATE members SET session=NULL WHERE trip=? AND id='alex'", id); err != nil {
		t.Fatal(err)
	}
	_, r = lab.request("/mcp", tools, token)
	if r.Code != 401 || list()["tripTitle"] != nil || list()["recovery"] != "membership" {
		t.Fatal("removed member still has access")
	}
}

func TestMCPProjectionAndDeleteConfirmation(t *testing.T) {
	lab := assistantLab(t)
	trip := str(lab.call(t, "/api/demo", M{}, 200)["id"])
	token := str(lab.call(t, "/api/credentials", M{"label": "Agenda", "scopes": accountScopes}, 200)["token"])
	rpc := func(name string, args M, wantError bool) M {
		t.Helper()
		data, resp := lab.request("/mcp", M{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": M{"name": name, "arguments": args}}, token)
		result := obj(data["result"])
		if resp.Code != 200 || truth(result["isError"]) != wantError || data["error"] != nil {
			t.Fatalf("tool %s failed (%d): %s", name, resp.Code, jsonText(result["content"]))
		}
		return obj(result["structuredContent"])
	}
	view := rpc("get_itinerary", M{"trip": trip}, false)
	if view["me"] != "alex" || len(arr(view["bookings"])) == 0 {
		t.Fatal("missing itinerary")
	}
	for _, item := range arr(view["bookings"]) {
		b := obj(item)
		if b["private"] != nil || b["provider"] != nil || b["contributor"] != nil || b["travelers"] == nil {
			t.Fatal("private information exposed or travelers missing")
		}
	}
	args := M{"trip": trip, "requestId": "hotel", "kind": "stay", "date": "2027-02-07", "location": "Hotel", "checkIn": "16:00", "travelers": []string{"alex"}}
	first := rpc("add_booking", args, false)
	if first["id"] == nil || rpc("add_booking", args, false)["id"] != first["id"] {
		t.Fatal("lost receipt")
	}
	args["location"] = "other"
	rpc("add_booking", args, true)
	rpc("get_itinerary", M{}, true)
	request := M{"trip": trip}
	summary := rpc("delete_trip", request, false)
	if summary["status"] != "confirmation_required" || !slices.Equal(arr(summary["losesAccess"]), []any{}) {
		t.Fatal("bad deletion preview")
	}
	request["confirmation"] = "0.invalid"
	rpc("delete_trip", request, true)
	request["confirmation"] = summary["confirmation"]
	if rpc("delete_trip", request, false)["status"] != "deleted" {
		t.Fatal("delete failed")
	}
	rpc("get_itinerary", M{"trip": trip}, true)
}

// Discovery must use the configured public HTTPS origin even when the HTTP
// request arrives through a reverse proxy with a different internal Host.
func TestOAuthHTTPSDiscoveryAndDenial(t *testing.T) {
	lab := assistantLab(t)
	const origin = "https://travel.invalid"
	lab.app.Auth.Origin = origin
	meta := lab.call(t, mcpResource, nil, 200)
	if meta["resource"] != origin+"/mcp" || !slices.Equal(arr(meta["authorization_servers"]), []any{origin}) {
		t.Fatal("protected resource did not use public HTTPS origin")
	}
	if metadata := lab.call(t, mcpMetadata, nil, 200); metadata["issuer"] != origin || metadata["authorization_endpoint"] != origin+mcpAuthorize || metadata["authorization_response_iss_parameter_supported"] != true {
		t.Fatal("wrong public issuer or endpoint")
	}
	query := url.Values{"response_type": {"code"}, "client_id": {"demo"}, "redirect_uri": {"https://client.invalid/return"}, "resource": {origin + "/mcp"}, "state": {"opaque state"}, "code_challenge_method": {"S256"}, "code_challenge": {s256(authRandom())}}
	deny := func(sentOrigin string, want int) M {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "http://proxy.internal"+mcpAuthorize+"?"+query.Encode(), strings.NewReader(`{"allow":"no"}`))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", sentOrigin)
		rec := httptest.NewRecorder()
		lab.app.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("got %d, want %d", rec.Code, want)
		}
		return decode(rec.Body.Bytes())
	}
	deny("http://proxy.internal", 403)
	redirect, err := url.Parse(str(deny(origin, 200)["url"]))
	if err != nil || redirect.Query().Get("state") != "opaque state" || redirect.Query().Get("iss") != origin || redirect.Query().Get("error") != "access_denied" || redirect.Query().Has("code") {
		t.Fatal("denial did not preserve issuer and state")
	}
	query.Set("resource", "http://proxy.internal/mcp")
	deny(origin, 400)
}
