package domain_test

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"flag"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Ulzuhan/trippanel/internal/domain"
	"github.com/Ulzuhan/trippanel/internal/web"
	jose "github.com/go-jose/go-jose/v4"
)

type data = domain.M

type identityLab struct {
	mu                        sync.Mutex
	issuer, callback, subject string
	signer                    jose.Signer
	jwk                       jose.JSONWebKey
	codes                     map[string]url.Values
	refresh, bearers          map[string]string
	deny, wrongNonce          bool
	onRefresh                 func()
}

func fakeID() string {
	var buf [32]byte
	rand.Read(buf[:])
	return base64.RawURLEncoding.EncodeToString(buf[:])
}

func (lab *identityLab) sign(body data) string {
	buf, _ := json.Marshal(body)
	signed, err := lab.signer.Sign(buf)
	if err != nil {
		panic(err)
	}
	jwt, err := signed.CompactSerialize()
	if err != nil {
		panic(err)
	}
	return jwt
}

func (lab *identityLab) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	lab.mu.Lock()
	defer lab.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	output := func(v any) { _ = json.NewEncoder(w).Encode(v) }
	switch r.URL.Path {
	case "/auth/v1/.well-known/openid-configuration":
		output(data{"issuer": lab.issuer, "authorization_endpoint": lab.issuer + "/authorize", "token_endpoint": lab.issuer + "/token", "userinfo_endpoint": lab.issuer + "/userinfo", "jwks_uri": lab.issuer + "/keys"})
	case "/auth/v1/keys":
		output(data{"keys": []jose.JSONWebKey{lab.jwk}})
	case "/auth/v1/authorize":
		v := r.URL.Query()
		if v.Get("client_id") != "trip" || v.Get("redirect_uri") != lab.callback || v.Get("scope") != "openid" || v.Get("code_challenge_method") != "S256" || v.Get("response_type") != "code" {
			w.WriteHeader(400)
			return
		}
		code := fakeID()
		lab.codes[code] = v
		w.Header().Set("Location", lab.callback+"?"+url.Values{"code": {code}, "state": {v.Get("state")}}.Encode())
		w.WriteHeader(303)
	case "/auth/v1/token":
		if r.FormValue("client_secret") != "example" || r.FormValue("client_id") != "trip" {
			w.WriteHeader(401)
			return
		}
		nonce, sub := "", lab.subject
		if r.FormValue("grant_type") == "authorization_code" {
			code := r.FormValue("code")
			v := lab.codes[code]
			delete(lab.codes, code)
			sum := sha256.Sum256([]byte(r.FormValue("code_verifier")))
			if v == nil || r.FormValue("redirect_uri") != lab.callback || v.Get("code_challenge") != base64.RawURLEncoding.EncodeToString(sum[:]) {
				w.WriteHeader(400)
				return
			}
			nonce = v.Get("nonce")
		} else if r.FormValue("grant_type") == "refresh_token" {
			refresh := r.FormValue("refresh_token")
			sub = lab.refresh[refresh]
			delete(lab.refresh, refresh)
			if lab.onRefresh != nil {
				lab.onRefresh()
				lab.onRefresh = nil
			}
			if sub == "" {
				w.WriteHeader(400)
				return
			}
		} else {
			w.WriteHeader(400)
			return
		}
		now := time.Now().Unix()
		group := "trippanel"
		if lab.deny {
			group = "another"
		}
		access := lab.sign(data{"iss": lab.issuer, "sub": sub, "exp": now + 3600, "iat": now, "aud": "authenticated", "client_id": "trip", "groups": []string{group}, "session_id": "browser"})
		refresh := fakeID()
		lab.bearers["Bearer "+access] = sub
		lab.refresh[refresh] = sub
		tokens := data{"access_token": access, "refresh_token": refresh, "token_type": "Bearer"}
		if nonce != "" {
			if lab.wrongNonce {
				nonce = "other"
			}
			sum := sha256.Sum256([]byte(access))
			tokens["id_token"] = lab.sign(data{"iss": lab.issuer, "sub": sub, "exp": now + 3600, "iat": now, "aud": []string{"trip"}, "nonce": nonce, "at_hash": base64.RawURLEncoding.EncodeToString(sum[:16])})
		}
		output(tokens)
	case "/auth/v1/userinfo":
		output(data{"sub": lab.bearers[r.Header.Get("Authorization")]})
	case "/auth/v1/logout":
		if r.URL.Query().Get("scope") != "local" {
			w.WriteHeader(403)
			return
		}
		w.WriteHeader(204)
	default:
		w.WriteHeader(404)
	}
}

func accountLab(t *testing.T, browser bool) (*identityLab, *domain.App, string) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	sign, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.ES256, Key: key}, (&jose.SignerOptions{}).WithHeader("kid", "test"))
	if err != nil {
		t.Fatal(err)
	}
	lab := &identityLab{signer: sign, jwk: jose.JSONWebKey{Key: &key.PublicKey, KeyID: "test", Algorithm: "ES256", Use: "sig"}, subject: "viajera-de-prueba",
		codes: map[string]url.Values{}, refresh: map[string]string{}, bearers: map[string]string{}}
	idp := httptest.NewServer(lab)
	t.Cleanup(idp.Close)
	appServer := httptest.NewUnstartedServer(nil)
	base := "http://" + appServer.Listener.Addr().String()
	lab.issuer = idp.URL + "/auth/v1"
	lab.callback = base + "/api/auth/callback"
	t.Setenv("TRIPPANEL_AUTH_MODE", "account")
	for k, v := range map[string]string{"ISSUER": lab.issuer, "INTERNAL_BASE": idp.URL, "CLIENT_ID": "trip", "CLIENT_SECRET": "example", "REDIRECT_URI": lab.callback, "REQUIRED_GROUP": "trippanel"} {
		t.Setenv("TRIPPANEL_OIDC_"+k, v)
	}
	t.Setenv("TRIPPANEL_MCP_CLIENTS", `{"lector":"`+base+`/test-client"}`)
	t.Setenv("KAICORP_FOOTER_LINKS", "1")
	app, err := domain.NewApp(filepath.Join(t.TempDir(), "account.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { app.DB.Close() })
	appServer.Config.Handler = app
	if browser {
		h, err := web.Frontend(app, "../../web")
		if err != nil {
			t.Fatal(err)
		}
		appServer.Config.Handler = h
	}
	appServer.Start()
	t.Cleanup(appServer.Close)
	return lab, app, base
}

// Run a browser test against a fresh signed provider and disposable database.
// go test ./internal/domain -run '^TestAccountBrowser$' -count=1 -args node tests/<scenario>
func TestAccountBrowser(t *testing.T) {
	args := flag.Args()
	if len(args) == 0 {
		t.Skip("browser command not supplied")
	}
	if len(args) > 1 && args[1] == "tests/assistant_setup_browser.cjs" {
		t.Setenv("TRIPPANEL_MCP_SELF_SERVICE", "1")
	}
	_, _, base := accountLab(t, true)
	command := exec.CommandContext(t.Context(), args[0], append(args[1:], base)...)
	command.Dir = "../.."
	command.Stdout = os.Stdout
	command.Stderr = os.Stderr
	if err := command.Run(); err != nil {
		t.Fatal(err)
	}
}

func TestAccountSessionAndDelegation(t *testing.T) {
	lab, app, base := accountLab(t, false)
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	token := ""
	request := func(path string, payload any, status int) data {
		t.Helper()
		if strings.HasPrefix(path, "/") {
			path = base + path
		}
		var body io.Reader
		method, mime := "GET", "application/json"
		if payload != nil {
			method = "POST"
			if form, ok := payload.(url.Values); ok {
				body = strings.NewReader(form.Encode())
				mime = "application/x-www-form-urlencoded"
			} else {
				b, _ := json.Marshal(payload)
				body = bytes.NewReader(b)
			}
		}
		r, err := http.NewRequest(method, path, body)
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Content-Type", mime)
		if strings.HasSuffix(path, "/mcp") {
			r.Header.Set("Accept", "application/json, text/event-stream")
			r.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := client.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		buf, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != status {
			t.Fatalf("%s: got %d want %d (%s)", r.URL.Path, resp.StatusCode, status, buf)
		}
		if status == 303 {
			return data{"url": resp.Header.Get("Location")}
		}
		out := data{}
		_ = json.Unmarshal(buf, &out)
		return out
	}
	bootstrap := request("/api/session", data{}, 200)
	if bootstrap["mode"] != "account" || bootstrap["authenticated"] != false {
		t.Fatal(bootstrap)
	}
	request("/api/session", nil, 401)
	login := func() string {
		start := request("/api/auth/login", data{"create": true}, 200)
		return request(start["url"].(string), nil, 303)["url"].(string)
	}
	callback := login()
	lab.mu.Lock()
	lab.wrongNonce = true
	lab.mu.Unlock()
	request(callback, nil, 403)
	request(callback, nil, 400)
	lab.mu.Lock()
	lab.wrongNonce = false
	lab.mu.Unlock()
	callback = login()
	if request(callback, nil, 303)["url"] != "/?crear=1" {
		t.Error("login continuation lost")
	}
	request(callback, nil, 400)
	before := request("/api/session", nil, 200)["viewSession"]
	if before == nil {
		t.Fatal("missing session marker")
	}
	start := request("/api/credentials", data{"label": "assistant", "scopes": []string{"read"}}, 200)
	end := request(start["url"].(string), nil, 303)
	redirect := request(end["url"].(string), nil, 303)
	location, _ := url.Parse(redirect["url"].(string))
	pickup := "/api/credentials/" + location.Query().Get("asistente") + "/token"
	token = request(pickup, data{}, 200)["token"].(string)
	request(pickup, data{}, 404)
	if request("/api/session", nil, 200)["viewSession"] != before {
		t.Fatal("delegation replaced web login")
	}
	rpc := data{"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
	request("/mcp", rpc, 200)
	stale := func() {
		if _, err := app.DB.Exec("UPDATE assistant_credentials SET renewed=unixepoch()-901"); err != nil {
			t.Fatal(err)
		}
	}
	stale()
	// Drop the caller while the provider consumes the previous token.
	// Its replacement must still be available at the next renewal.
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	lab.mu.Lock()
	lab.onRefresh = cancel
	lab.mu.Unlock()
	raw, _ := json.Marshal(rpc)
	aborted := httptest.NewRequestWithContext(ctx, "POST", base+"/mcp", bytes.NewReader(raw))
	aborted.Header.Set("Authorization", "Bearer "+token)
	aborted.Header.Set("Content-Type", "application/json")
	aborted.Header.Set("Accept", "application/json, text/event-stream")
	app.ServeHTTP(httptest.NewRecorder(), aborted)
	if ctx.Err() == nil {
		t.Fatal("renewal not reached")
	}
	stale()
	request("/mcp", rpc, 200)
	stale()
	lab.mu.Lock()
	lab.deny = true
	lab.mu.Unlock()
	request("/mcp", rpc, 401)
	now := time.Now().Unix()
	logout := lab.sign(data{"jti": fakeID(), "iss": lab.issuer, "iat": now, "exp": now + 120, "sub": lab.subject, "aud": "trip", "events": data{"http://schemas.openid.net/event/backchannel-logout": data{}}})
	for range 2 {
		request("/api/auth/backchannel", url.Values{"logout_token": {logout}}, 200)
	}
	request("/api/session", nil, 401)
}
