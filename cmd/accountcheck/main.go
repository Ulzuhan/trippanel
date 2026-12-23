// Command accountcheck runs protected Account integration checks on loopback.
// It creates an isolated PostgreSQL cluster with a private Unix socket. All
// users, keys, tokens and provider settings exist only for the duration of a run.
package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	jose "github.com/go-jose/go-jose/v4"
)

type object = map[string]any
type lab struct {
	dir, root, authBin, accountBin, accountSource, image string
	landing                                              int
	auth, issuer, admin, anon                            string
	revokeInAccount                                      bool
}

const callback = "/api/auth/callback"
const emailLinkSeconds = "86400" // Un mismo día en los dos servicios del ensayo.

func check(err error) {
	if err != nil {
		panic(err)
	}
}
func must(ok bool, message string) {
	if !ok {
		panic(message)
	}
}
func jsonData(value any) []byte   { data, err := json.Marshal(value); check(err); return data }
func text(value any) string       { s, _ := value.(string); return s }
func read(path string) []byte     { b, err := os.ReadFile(path); check(err); return b }
func absolute(path string) string { abs, err := filepath.Abs(path); check(err); return abs }
func secret(size int) string {
	data := make([]byte, size)
	rand.Read(data)
	return base64.RawURLEncoding.EncodeToString(data)
}
func hexKey(size int) string {
	data := make([]byte, size)
	rand.Read(data)
	return hex.EncodeToString(data)
}
func socket() net.Listener       { l, err := net.Listen("tcp4", "127.0.0.1:0"); check(err); return l }
func port(l net.Listener) string { return strconv.Itoa(l.Addr().(*net.TCPAddr).Port) }
func origin(port string) string  { return "http://127.0.0.1:" + port }
func urlOf(raw string) *url.URL  { u, err := url.Parse(raw); check(err); return u }

func command(dir string, env []string, input []byte, name string, args ...string) []byte {
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	cmd.Env = env
	cmd.Stdin = bytes.NewReader(input)
	b, err := cmd.Output()
	if err != nil {
		if name == "pg_ctl" {
			if e, ok := err.(*exec.ExitError); ok {
				fmt.Fprintln(os.Stderr, string(e.Stderr))
			}
			if data, e := os.ReadFile(filepath.Join(dir, "postgres.log")); e == nil && args[len(args)-1] == "start" {
				fmt.Fprintln(os.Stderr, string(data))
			}
		}
		panic(fmt.Sprintf("%s: %v", filepath.Base(name), err))
	}
	return b
}
func start(dir string, env []string, name string, args ...string) func() {
	cmd := exec.Command(name, args...)
	cmd.Dir = dir
	cmd.Env = env
	check(cmd.Start())
	ended := make(chan struct{})
	go func() { _ = cmd.Wait(); close(ended) }()
	return func() {
		_ = cmd.Process.Signal(syscall.SIGTERM)
		select {
		case <-ended:
		case <-time.After(8 * time.Second):
			_ = cmd.Process.Kill()
			<-ended
		}
	}
}
func processEnv(values map[string]string) []string {
	env := []string{"PATH=" + os.Getenv("PATH"), "LC_ALL=C"}
	for k, v := range values {
		env = append(env, k+"="+v)
	}
	return env
}
func ready(client *http.Client, endpoint string) {
	ctx, cancel := context.WithTimeout(context.Background(), 16*time.Second)
	defer cancel()
	for ctx.Err() == nil {
		r, err := http.NewRequestWithContext(ctx, "GET", endpoint, nil)
		check(err)
		resp, err := client.Do(r)
		if err == nil {
			resp.Body.Close()
			if resp.StatusCode == 200 {
				return
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	panic("No respondió la sonda local " + endpoint)
}

var local = &http.Client{Transport: &http.Transport{}, Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func request(c *http.Client, endpoint string, body any, token string, want int) object {
	mime, method := "application/json", "GET"
	var reader io.Reader
	if body != nil {
		method = "POST"
		if form, ok := body.(url.Values); ok {
			mime = "application/x-www-form-urlencoded"
			reader = strings.NewReader(form.Encode())
		} else {
			reader = bytes.NewReader(jsonData(body))
		}
	}
	r, err := http.NewRequest(method, endpoint, reader)
	check(err)
	r.Header.Set("Content-Type", mime)
	r.Header.Set("Origin", r.URL.Scheme+"://"+r.URL.Host)
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	if r.URL.Path == "/mcp" {
		r.Header.Set("Accept", "application/json, text/event-stream")
	}
	resp, err := c.Do(r)
	if err != nil {
		panic("No se pudo contactar con " + r.URL.Path)
	}
	defer resp.Body.Close()
	buf, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	check(err)
	if resp.StatusCode != want {
		panic(fmt.Sprintf("%s: HTTP %d, se esperaba %d", r.URL.Path, resp.StatusCode, want))
	}
	if want == 302 || want == 303 {
		return object{"url": resp.Header.Get("Location")}
	}
	if strings.HasPrefix(resp.Header.Get("Content-Type"), "text/html") {
		return object{"html": string(buf)}
	}
	out := object{}
	if len(buf) != 0 {
		check(json.Unmarshal(buf, &out))
	}
	return out
}

func (l *lab) sql(sql string) {
	command(l.dir, processEnv(nil), []byte(sql), "psql", "-Xq", "-v", "ON_ERROR_STOP=1", "-h", l.dir, "-U", "postgres", "-d", "postgres")
}
func (l *lab) group(email string) {
	l.sql(fmt.Sprintf(`CREATE OR REPLACE FUNCTION public.group_hook(event jsonb) RETURNS jsonb LANGUAGE sql AS
	$$ SELECT jsonb_set(event, '{claims,groups}', CASE WHEN event #>> '{claims,email}' = '%s'
	THEN '["trippanel"]'::jsonb ELSE '[]'::jsonb END) $$;`, email))
}

func (l *lab) database(role, password string) string {
	u := url.URL{Scheme: "postgres", Host: "localhost", Path: "/postgres", User: url.User(role)}
	if password != "" {
		u.User = url.UserPassword(role, password)
	}
	u.RawQuery = url.Values{"sslmode": {"disable"}, "host": {l.dir}}.Encode()
	return u.String()
}

func (l *lab) register(redirect string) object {
	return request(local, l.auth+"/admin/oauth/clients", object{"client_name": "TripPanel", "client_uri": strings.TrimSuffix(redirect, callback),
		"grant_types": []string{"authorization_code", "refresh_token"}, "redirect_uris": []string{redirect}, "token_endpoint_auth_method": "client_secret_post"}, l.admin, 201)
}

func (l *lab) startAuth(issuer, portal string) func() {
	listener := socket()
	serverPort := port(listener)
	l.auth = origin(serverPort)
	if issuer == "" {
		issuer = l.auth
	}
	l.issuer = issuer
	consent, hook := "/consent", "group_hook"
	if portal == "" {
		portal = issuer
	} else {
		consent = "/oauth/consent"
		hook = "custom_access_token_hook"
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	check(err)
	jwk := jose.JSONWebKey{Key: key, KeyID: "account-lab", Algorithm: "ES256", Use: "sig"}
	var k object
	check(json.Unmarshal(jsonData(jwk), &k))
	k["key_ops"] = []string{"sign", "verify"}
	env := processEnv(map[string]string{
		"DB_NAMESPACE": "auth", "PORT": serverPort, "API_EXTERNAL_URL": issuer,
		"GOTRUE_API_HOST": "127.0.0.1", "GOTRUE_API_PORT": serverPort, "GOTRUE_SITE_URL": portal,
		"GOTRUE_DB_DRIVER": "postgres", "GOTRUE_DB_DATABASE_URL": l.database("supabase_auth_admin", ""),
		"GOTRUE_JWT_KEYS": string(jsonData([]object{k})), "GOTRUE_JWT_SECRET": secret(48), "GOTRUE_JWT_ISSUER": issuer, "GOTRUE_JWT_VALID_METHODS": "ES256",
		"GOTRUE_JWT_ADMIN_ROLES": "service_role", "GOTRUE_JWT_DEFAULT_GROUP_NAME": "authenticated", "GOTRUE_JWT_AUD": "authenticated",
		"GOTRUE_OAUTH_SERVER_ENABLED": "true", "GOTRUE_OAUTH_SERVER_ISSUER": issuer, "GOTRUE_OAUTH_SERVER_AUTHORIZATION_PATH": consent,
		"GOTRUE_MAILER_OTP_EXP": emailLinkSeconds, "GOTRUE_EXTERNAL_EMAIL_ENABLED": "true", "GOTRUE_MAILER_AUTOCONFIRM": "true",
		"GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_ENABLED": "true", "GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_URI": "pg-functions://postgres/public/" + hook,
	})
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.ES256, Key: key}, (&jose.SignerOptions{}).WithHeader("kid", "account-lab").WithType("JWT"))
	check(err)
	apiKey := func(role string) string {
		signed, err := signer.Sign(jsonData(object{"role": role, "iss": issuer, "aud": "authenticated", "exp": time.Now().Unix() + 600}))
		check(err)
		token, err := signed.CompactSerialize()
		check(err)
		return token
	}
	l.admin, l.anon = apiKey("service_role"), apiKey("anon")
	check(listener.Close())
	return start(l.dir, env, l.authBin)
}

func (l *lab) run() {
	l.root = absolute(".")
	l.authBin = absolute(l.authBin)
	if l.accountBin != "" {
		l.accountBin = absolute(l.accountBin)
		l.accountSource = absolute(l.accountSource)
	}
	dir, err := os.MkdirTemp("/tmp", "tp-account-")
	check(err)
	l.dir = dir
	defer os.RemoveAll(dir)
	pg := filepath.Join(dir, "pg")
	command(dir, processEnv(nil), nil, "initdb", "-D", pg, "-U", "postgres", "-A", "trust", "--no-locale", "--encoding=UTF8")
	command(dir, processEnv(nil), nil, "pg_ctl", "-D", pg, "-l", filepath.Join(dir, "postgres.log"), "-o", "-h '' -k '"+dir+"'", "-w", "start")
	defer command(dir, processEnv(nil), nil, "pg_ctl", "-D", pg, "-m", "fast", "-w", "stop")
	l.sql(`CREATE ROLE supabase_auth_admin LOGIN CREATEROLE;
		CREATE ROLE anon NOLOGIN;
		CREATE ROLE authenticated NOLOGIN;
		CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
		GRANT CREATE ON DATABASE postgres TO supabase_auth_admin;
		ALTER ROLE supabase_auth_admin SET search_path TO auth;`)
	l.group("miembro@example.com")
	if l.accountBin == "" {
		stop := l.startAuth("", "")
		defer stop()
		ready(local, l.auth+"/health")
		l.testAuth()
	} else {
		l.testPortal()
	}
}

func main() {
	var l lab
	flag.StringVar(&l.authBin, "auth-bin", "", "Binario local de Supabase Auth")
	flag.StringVar(&l.accountBin, "account-bin", "", "Binario del portal Account")
	flag.StringVar(&l.accountSource, "account-source", "", "Árbol de fuentes del portal Account")
	flag.StringVar(&l.image, "app-image", "", "Identificador SHA-256 de imagen local")
	flag.IntVar(&l.landing, "landing-port", 0, "Puerto de la página local opcional")
	flag.BoolVar(&l.revokeInAccount, "revoke-in-account", false, "Ensayar la retirada de la concesión por su titular en Account")
	flag.Parse()
	if flag.NArg() != 0 || (l.revokeInAccount && l.accountBin != "") || l.authBin == "" || (l.accountBin == "") != (l.accountSource == "") || l.landing < 0 || l.landing > 65535 ||
		l.image != "" && (l.accountBin == "" || !regexp.MustCompile(`^sha256:[0-9a-f]{64}$`).MatchString(l.image)) {
		flag.Usage()
		os.Exit(2)
	}
	defer func() {
		if v := recover(); v != nil {
			fmt.Fprintln(os.Stderr, "Account:", v)
			os.Exit(1)
		}
	}()
	l.run()
}
