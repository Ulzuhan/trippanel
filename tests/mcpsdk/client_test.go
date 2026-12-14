// Interoperability with the official client. Keep the SDK and its dependency
// graph out of production builds. All HTTP traffic stays on loopback.
package mcpsdk

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Ulzuhan/trippanel/internal/domain"
	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/modelcontextprotocol/go-sdk/oauthex"
	"golang.org/x/oauth2"
)

type M = map[string]any

const callback = "https://client.invalid/return"

type lab struct {
	app  *domain.App
	base string
}

func server(t *testing.T) lab {
	return oauthServer(t, false)
}

func oauthServer(t *testing.T, personal bool) lab {
	t.Helper()
	for _, item := range os.Environ() {
		if k, _, _ := strings.Cut(item, "="); strings.HasPrefix(k, "TRIPPANEL_") {
			t.Setenv(k, "")
			if err := os.Unsetenv(k); err != nil {
				t.Fatal(err)
			}
		}
	}
	if personal {
		t.Setenv("TRIPPANEL_MCP_SELF_SERVICE", "1")
	} else {
		t.Setenv("TRIPPANEL_MCP_CLIENTS", `{"test-sdk":"`+callback+`"}`)
	}
	app, err := domain.NewApp(filepath.Join(t.TempDir(), "db"))
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(app)
	t.Cleanup(func() { s.Close(); app.DB.Close() })
	return lab{app, s.URL}
}

type browser struct {
	t      *testing.T
	base   string
	client *http.Client
}

func (l lab) login(t *testing.T) browser {
	jar, err := cookiejar.New(nil)
	if err != nil {
		t.Fatal(err)
	}
	b := browser{t, l.base, &http.Client{Jar: jar, Timeout: 5 * time.Second}}
	b.api("/api/session", M{})
	return b
}

func (b browser) request(ctx context.Context, path string, data M, status int) ([]byte, error) {
	var body []byte
	method := "GET"
	if data != nil {
		method = "POST"
		var err error
		body, err = json.Marshal(data)
		if err != nil {
			return nil, err
		}
	}
	r, err := http.NewRequestWithContext(ctx, method, b.base+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	r.Header.Set("Origin", b.base)
	r.Header.Set("Content-Type", "application/json")
	resp, err := b.client.Do(r)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != status {
		return nil, fmt.Errorf("%s %s: want %d, got %d", method, r.URL.Path, status, resp.StatusCode)
	}
	return io.ReadAll(resp.Body)
}

func (b browser) api(path string, data M) M {
	b.t.Helper()
	raw, err := b.request(b.t.Context(), path, data, 200)
	if err != nil {
		b.t.Fatal(err)
	}
	var out M
	if err = json.Unmarshal(raw, &out); err != nil {
		b.t.Fatal(err)
	}
	return out
}

type agent struct {
	t *testing.T
	*mcp.ClientSession
}

func (l lab) connect(t *testing.T, transport *mcp.StreamableClientTransport) agent {
	t.Helper()
	transport.Endpoint = l.base + "/mcp"
	transport.DisableStandaloneSSE = true
	transport.MaxRetries = -1
	client := mcp.NewClient(&mcp.Implementation{Name: "TripPanel SDK test", Version: "1.0.0"}, nil)
	s, err := client.Connect(t.Context(), transport, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return agent{t, s}
}

func (l lab) manual(t *testing.T, b browser, prefix string, scopes ...string) agent {
	token := b.api(prefix+"/credentials", M{"scopes": scopes, "label": "SDK"})["token"].(string)
	httpClient := oauth2.NewClient(t.Context(), oauth2.StaticTokenSource(&oauth2.Token{AccessToken: token}))
	return l.connect(t, &mcp.StreamableClientTransport{HTTPClient: httpClient})
}

func (a agent) tools() map[string]*mcp.Tool {
	a.t.Helper()
	list, err := a.ListTools(a.t.Context(), nil)
	if err != nil {
		a.t.Fatal(err)
	}
	out := map[string]*mcp.Tool{}
	for _, v := range list.Tools {
		out[v.Name] = v
	}
	return out
}

func (a agent) invoke(name string, args M, wantError bool) M {
	a.t.Helper()
	result, err := a.CallTool(a.t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		a.t.Fatal(err)
	}
	if result.IsError != wantError {
		a.t.Fatalf("tool %s unexpected error state, content: %v", name, result.Content)
	}
	if wantError {
		return nil
	}
	return result.StructuredContent.(M)
}

func (a agent) call(name string, args M) M {
	a.t.Helper()
	return a.invoke(name, args, false)
}
func (a agent) reject(name string, args M) {
	a.t.Helper()
	a.invoke(name, args, true)
}

// Only the interactive part is simulated. The SDK discovers the protected
// resource and issuer, performs PKCE and exchanges the single-use code.
type consent struct {
	browser
	clientID          string
	trip              string
	decline, declined atomic.Bool
}

var proofPattern = regexp.MustCompile(`data-confirm="([a-f0-9]+)"`)

func (c *consent) requestCode(ctx context.Context, args *auth.AuthorizationArgs) (*auth.AuthorizationResult, error) {
	if !strings.HasPrefix(args.URL, c.base+"/oauth/authorize?") {
		return nil, errors.New("unexpected consent URL")
	}
	path := strings.TrimPrefix(args.URL, c.base)
	query, err := url.Parse(path)
	if err != nil || query.Query().Get("resource") != c.base+"/mcp" || query.Query().Get("client_id") != c.clientID || query.Query().Get("scope") != "read" || query.Query().Get("code_challenge_method") != "S256" {
		return nil, errors.New("authorization parameters do not match registration")
	}
	raw, err := c.request(ctx, path, nil, 200)
	if err != nil {
		return nil, err
	}
	proof := proofPattern.FindSubmatch(raw)
	if len(proof) != 2 {
		return nil, errors.New("missing consent proof")
	}
	allow := "yes"
	if c.decline.Load() {
		allow = "no"
	}
	raw, err = c.request(ctx, path, M{"allow": allow, "trip": c.trip, "confirm": string(proof[1])}, 200)
	if err != nil {
		return nil, err
	}
	var out struct{ URL string }
	if err = json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	redirect, err := url.Parse(out.URL)
	if err != nil || !strings.HasPrefix(out.URL, callback+"?") {
		return nil, errors.New("wrong redirect")
	}
	p := redirect.Query()
	if p.Get("state") != query.Query().Get("state") || p.Get("iss") != c.base {
		return nil, errors.New("state or issuer mismatch")
	}
	if allow == "no" {
		if p.Get("error") == "access_denied" && !p.Has("code") {
			c.declined.Store(true)
		}
		return nil, errors.New("consent declined")
	}
	return &auth.AuthorizationResult{State: p.Get("state"), Code: p.Get("code"), Iss: p.Get("iss")}, nil
}

type observer struct {
	registered, exchanged, unauthorized atomic.Int32
}

func (o *observer) RoundTrip(r *http.Request) (*http.Response, error) {
	resp, err := http.DefaultTransport.RoundTrip(r)
	if err == nil {
		switch r.URL.Path {
		case "/oauth/register":
			if resp.StatusCode == 201 {
				o.registered.Add(1)
			}
		case "/oauth/token":
			if resp.StatusCode == 200 {
				o.exchanged.Add(1)
			}
		case "/mcp":
			if resp.StatusCode == 401 {
				o.unauthorized.Add(1)
			}
		}
	}
	return resp, err
}

func TestOfficialSDKOAuth(t *testing.T) {
	for _, scenario := range []string{"personal", "preregistered", "revoked", "expired", "membership"} {
		t.Run(scenario, func(t *testing.T) {
			l := oauthServer(t, scenario == "personal")
			alex := l.login(t)
			trip := alex.api("/api/demo", M{})["id"].(string)
			alex.api("/api/demo", M{}) // another trip must not be listed
			c := &consent{browser: alex, trip: trip, clientID: "test-sdk"}
			if scenario == "personal" {
				c.clientID = alex.api("/api/credentials/clients", M{"label": "SDK", "redirect": callback, "confirmed": true})["id"].(string)
			}
			if scenario == "membership" {
				c.browser = l.login(t)
				c.api("/api/join", alex.api("/api/trips/"+trip+"/invite", M{"member": "sam"}))
			}
			log := new(observer)
			httpClient := &http.Client{Transport: log, Timeout: 5 * time.Second}
			cfg := &auth.AuthorizationCodeHandlerConfig{Client: httpClient, RedirectURL: callback, AuthorizationCodeFetcher: c.requestCode}
			if scenario == "preregistered" || scenario == "personal" {
				cfg.PreregisteredClient = &oauthex.ClientCredentials{ClientID: c.clientID, Issuer: l.base}
			} else {
				cfg.DynamicClientRegistrationConfig = &auth.DynamicClientRegistrationConfig{
					Metadata: &oauthex.ClientRegistrationMetadata{RedirectURIs: []string{callback}, TokenEndpointAuthMethod: "none", Scope: "read", GrantTypes: []string{"authorization_code", "refresh_token"}},
				}
			}
			handler, err := auth.NewAuthorizationCodeHandler(cfg)
			if err != nil {
				t.Fatal(err)
			}
			a := l.connect(t, &mcp.StreamableClientTransport{OAuthHandler: handler, HTTPClient: httpClient})
			if tools := a.tools(); tools["get_itinerary"] == nil || tools["add_booking"] != nil {
				t.Fatal("wrong tool scopes")
			}
			if trips := a.call("list_trips", M{})["trips"].([]any); len(trips) != 1 || trips[0].(M)["id"] != trip {
				t.Fatal("wrong trip visibility")
			}
			if log.exchanged.Load() != 1 || (log.registered.Load() == 1) != (cfg.PreregisteredClient == nil) {
				t.Fatal("wrong client registration or exchange count")
			}
			source, err := handler.TokenSource(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			token, err := source.Token()
			if err != nil || token.Extra("scope") != "read" || token.RefreshToken != "" {
				t.Fatal("unexpected token scope or refresh token")
			}
			credentials := func() []any { return c.api("/api/credentials", nil)["credentials"].([]any) }
			issued := credentials()
			if len(issued) != 1 || issued[0].(M)["trip"] != trip {
				t.Fatal("wrong credential listing")
			}
			id := issued[0].(M)["id"].(string)
			revoke := "/api/credentials/" + id + "/revoke"
			switch scenario {
			case "expired":
				_, err = l.app.DB.Exec("UPDATE assistant_credentials SET expires=unixepoch()-1 WHERE id=?", id)
				if err != nil || credentials()[0].(M)["status"] != "expired" {
					t.Fatal("missing expiration")
				}
			case "membership":
				_, err = l.app.DB.Exec("UPDATE members SET session=NULL WHERE trip=? AND id='sam'", trip)
				if err != nil || credentials()[0].(M)["status"] != "suspended" {
					t.Fatal("missing suspension")
				}
			default:
				c.api(revoke, M{})
			}
			before := log.unauthorized.Load()
			c.decline.Store(true)
			if _, err = a.ListTools(t.Context(), nil); err == nil || log.unauthorized.Load() <= before || !c.declined.Load() || log.exchanged.Load() != 1 {
				t.Fatalf("expected HTTP 401 and denied reauthorization; denied=%v, err=%v", c.declined.Load(), err)
			}
			c.api(revoke, M{})
			if len(credentials()) != 0 {
				t.Fatal("unexpected second credential")
			}
		})
	}
}
