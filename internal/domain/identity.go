package domain

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	jose "github.com/go-jose/go-jose/v4"

	"github.com/Ulzuhan/trippanel/internal/sessioncheck"
)

const (
	accountCallback = "/api/auth/callback"
	logoutEvent     = "http://schemas.openid.net/event/backchannel-logout"
	oidcDenied      = "Account no ha acreditado el acceso solicitado."
)

// Auth is immutable after startup, apart from the discovery cache and logout capability.
// Origin is empty in local mode. Binding is also stored on sessions and grants.
type Auth struct {
	checks                                                          *sessioncheck.Client
	selfService                                                     bool
	httpClient                                                      *http.Client
	Origin, Binding, AccountURL                                     string
	clients                                                         map[string]string
	issuer, public, internal, path, redirect, client, secret, group string
	ttl                                                             int
	mu                                                              sync.Mutex
	cache                                                           map[string]oidcDocument
	nextRefresh                                                     time.Time
	logoutUnsupported                                               atomic.Bool
}

type oidcDocument struct {
	until time.Time
	data  M
}

func authURL(raw string, internal bool) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || strings.ContainsAny(raw, "\\?#") ||
		strings.IndexFunc(raw, func(c rune) bool { return c <= 32 || c == 127 }) >= 0 ||
		(u.Scheme != "https" && !(u.Scheme == "http" && (internal || u.Hostname() == "127.0.0.1" || u.Hostname() == "::1" || strings.EqualFold(u.Hostname(), "localhost")))) {
		return nil, errors.New("Comprueba las URLs de la configuración OIDC.")
	}
	return u, nil
}

func NewAuth() (*Auth, error) {
	clients, err := mcpClients()
	if err != nil {
		return nil, err
	}
	checks, err := sessioncheck.FromEnv("TRIPPANEL")
	if err != nil {
		return nil, err
	}
	a := &Auth{checks: checks, Binding: "local", clients: clients, cache: map[string]oidcDocument{}}
	if err := a.configureSelfService(); err != nil {
		return nil, err
	}
	mode := os.Getenv("TRIPPANEL_AUTH_MODE")
	configured := false
	for _, k := range os.Environ() {
		if strings.HasPrefix(k, "TRIPPANEL_OIDC_") {
			configured = true
			break
		}
	}
	if !configured && (mode == "" || mode == "local") {
		return a, nil
	}
	if mode != "" && mode != "account" {
		return nil, errors.New("Modo de autenticación incompleto o desconocido.")
	}
	for k, v := range map[string]*string{"ISSUER": &a.issuer, "CLIENT_ID": &a.client, "CLIENT_SECRET": &a.secret, "REDIRECT_URI": &a.redirect, "REQUIRED_GROUP": &a.group} {
		*v = strings.TrimSpace(os.Getenv("TRIPPANEL_OIDC_" + k))
		if *v == "" {
			return nil, fmt.Errorf("Falta TRIPPANEL_OIDC_%s", k)
		}
	}
	a.issuer = strings.TrimRight(a.issuer, "/")
	issuer, err := authURL(a.issuer, false)
	if err != nil {
		return nil, err
	}
	redirect, err := authURL(a.redirect, false)
	if err != nil {
		return nil, err
	}
	if redirect.EscapedPath() != accountCallback {
		return nil, errors.New("La callback debe terminar en " + accountCallback)
	}
	a.public = issuer.Scheme + "://" + issuer.Host
	a.path = issuer.EscapedPath()
	a.Origin = redirect.Scheme + "://" + redirect.Host
	a.internal = os.Getenv("TRIPPANEL_OIDC_INTERNAL_BASE")
	if a.internal == "" {
		a.internal = a.public
	}
	internal, err := authURL(a.internal, true)
	if err != nil {
		return nil, err
	}
	if internal.EscapedPath() != "" && internal.EscapedPath() != "/" {
		return nil, errors.New("INTERNAL_BASE debe ser un origen.")
	}
	a.internal = strings.TrimSuffix(a.internal, "/")
	a.AccountURL = os.Getenv("TRIPPANEL_ACCOUNT_URL")
	if a.AccountURL != "" {
		if _, err = authURL(a.AccountURL, false); err != nil {
			return nil, err
		}
	}
	ttl := 2
	if t, ok := os.LookupEnv("TRIPPANEL_SESSION_TTL_HOURS"); ok {
		ttl, err = strconv.Atoi(t)
	}
	if err != nil || ttl < 1 || ttl > 24 {
		return nil, errors.New("SESSION_TTL_HOURS debe estar entre 1 y 24.")
	}
	a.ttl = ttl * 3600
	a.httpClient = &http.Client{Timeout: 6 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	if file := os.Getenv("SSL_CERT_FILE"); file != "" {
		data, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(data) {
			return nil, errors.New("Certificado de Account no válido.")
		}
		a.httpClient.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}
	}
	a.Binding = digest(identityContext(a.issuer, a.client, a.group))
	return a, nil
}

// Existing seals and request fingerprints use sorted ASCII JSON, including
// surrogate pairs for non-BMP characters. Go's default HTML escapes differ.
func canonicalASCII(v any) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		panic(err)
	}
	s := strings.TrimSuffix(buf.String(), "\n")
	var out strings.Builder
	out.Grow(len(s))
	for _, c := range s {
		if c < 127 {
			out.WriteRune(c)
		} else if c <= 0xffff {
			fmt.Fprintf(&out, "\\u%04x", c)
		} else {
			hi, lo := utf16.EncodeRune(c)
			fmt.Fprintf(&out, "\\u%04x\\u%04x", hi, lo)
		}
	}
	return out.String()
}

func identityContext(parts ...string) string {
	for i, s := range parts {
		parts[i] = canonicalASCII(s)
	}
	return "[" + strings.Join(parts, ", ") + "]"
}

func (a *Auth) grantCipher() cipher.AEAD {
	k, err := hkdf.Key(sha256.New, []byte(a.secret), nil, "trippanel/assistant-grant/v1", 32)
	if err != nil {
		panic(err)
	}
	block, err := aes.NewCipher(k)
	if err != nil {
		panic(err)
	}
	seal, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		panic(err)
	}
	return seal
}

func (a *Auth) seal(id, refresh string) []byte {
	return a.grantCipher().Seal(nil, nil, []byte(refresh), []byte(identityContext(id, a.Binding)))
}

func (a *Auth) unseal(id string, sealed []byte) string {
	data, err := a.grantCipher().Open(nil, nil, sealed, []byte(identityContext(id, a.Binding)))
	if err != nil || !utf8.Valid(data) {
		return ""
	}
	return string(data)
}

func authRandom() string {
	var b [32]byte
	rand.Read(b[:])
	return base64.RawURLEncoding.EncodeToString(b[:])
}

func s256(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func boundedAuth(v any, limit int) bool {
	s, ok := v.(string)
	return ok && s != "" && utf8.RuneCountInString(s) <= limit && strings.IndexFunc(s, func(c rune) bool { return c < 32 }) < 0
}

// Do not accept ambiguous tokens, provider metadata or duplicate client registrations.
func authObject(data []byte) M {
	if !utf8.Valid(data) {
		return nil
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	var read func(int) (any, bool)
	read = func(depth int) (any, bool) {
		if depth > 32 {
			return nil, false
		}
		token, err := d.Token()
		if err != nil {
			return nil, false
		}
		switch token {
		case json.Delim('{'):
			m := M{}
			for d.More() {
				key, err := d.Token()
				if err != nil {
					return nil, false
				}
				k, ok := key.(string)
				if !ok {
					return nil, false
				}
				if _, duplicate := m[k]; duplicate {
					return nil, false
				}
				m[k], ok = read(depth + 1)
				if !ok {
					return nil, false
				}
			}
			_, err = d.Token()
			return m, err == nil
		case json.Delim('['):
			var items []any
			for d.More() {
				v, ok := read(depth + 1)
				if !ok {
					return nil, false
				}
				items = append(items, v)
			}
			_, err = d.Token()
			return items, err == nil
		default:
			return token, true
		}
	}
	v, ok := read(0)
	if !ok {
		return nil
	}
	if _, err := d.Token(); err != io.EOF {
		return nil
	}
	m, _ := v.(M)
	return m
}

func (a *Auth) accountRequest(endpoint string, form url.Values, bearer string) (int, M) {
	method := http.MethodGet
	var body io.Reader
	if form != nil {
		method = http.MethodPost
		body = strings.NewReader(form.Encode())
	}
	r, err := http.NewRequest(method, endpoint, body)
	if err != nil {
		return 0, nil
	}
	r.Header.Set("Accept", "application/json")
	if form != nil {
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if bearer != "" {
		r.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := a.httpClient.Do(r)
	if err != nil {
		return 0, nil
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return resp.StatusCode, nil
	}
	const maxBody = 512 << 10
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil || len(data) > maxBody {
		return resp.StatusCode, nil
	}
	return resp.StatusCode, authObject(data)
}

func (a *Auth) fetchAccount(endpoint string, form url.Values, bearer string) M {
	_, data := a.accountRequest(endpoint, form, bearer)
	if data == nil {
		fail(503, "Account no pudo completar la verificación. Vuelve a iniciar sesión.")
	}
	return data
}

func (a *Auth) document(endpoint string) M {
	a.mu.Lock()
	defer a.mu.Unlock()
	if doc := a.cache[endpoint]; time.Now().Before(doc.until) {
		return doc.data
	}
	data := a.fetchAccount(endpoint, nil, "")
	a.cache[endpoint] = oidcDocument{time.Now().Add(5 * time.Minute), data}
	return data
}

func (a *Auth) endpoints() map[string]string {
	doc := a.document(a.internal + a.path + "/.well-known/openid-configuration")
	if doc["issuer"] != a.issuer {
		fail(503, "Account anuncia otro emisor.")
	}
	endpoints := map[string]string{}
	for _, k := range []string{"authorization_endpoint", "token_endpoint", "userinfo_endpoint", "jwks_uri"} {
		u, err := authURL(str(doc[k]), true)
		if err != nil {
			fail(503, "Discovery de Account incompleto.")
		}
		origin := u.Scheme + "://" + u.Host
		if origin != a.public && origin != a.internal {
			fail(503, "Endpoint de Account fuera del origen configurado.")
		}
		base := a.internal
		if k == "authorization_endpoint" {
			base = a.public
		}
		endpoints[k] = base + u.EscapedPath()
	}
	return endpoints
}

func (a *Auth) signingKeys(endpoint, kid string) []any {
	keys, _ := a.document(endpoint)["keys"].([]any)
	for _, raw := range keys {
		k, _ := raw.(M)
		if k["kid"] == kid {
			return keys
		}
	}
	a.mu.Lock()
	if time.Now().Before(a.nextRefresh) {
		a.mu.Unlock()
		return nil
	}
	a.nextRefresh = time.Now().Add(5 * time.Second)
	delete(a.cache, endpoint)
	a.mu.Unlock()
	keys, _ = a.document(endpoint)["keys"].([]any)
	return keys
}

func authContains(v any, value string) bool {
	list, ok := v.([]any)
	if !ok {
		return false
	}
	found := false
	for _, raw := range list {
		s, ok := raw.(string)
		if !ok {
			return false
		}
		if s == value {
			found = true
		}
	}
	return found
}

func jwtTime(claims M, k string) int64 {
	n, ok := claims[k].(json.Number)
	if !ok {
		fail(403, oidcDenied)
	}
	t, err := n.Int64()
	if err != nil {
		fail(403, oidcDenied)
	}
	return t
}

func (a *Auth) claims(raw any, jwks, aud string, access bool, required ...string) M {
	if !boundedAuth(raw, 32768) {
		fail(403, oidcDenied)
	}
	token := str(raw)
	algorithms := []jose.SignatureAlgorithm{jose.ES256}
	if !access {
		algorithms = append(algorithms, jose.RS256)
	}
	signed, err := jose.ParseSignedCompact(token, algorithms)
	if err != nil || len(signed.Signatures) != 1 {
		fail(403, oidcDenied)
	}
	header := signed.Signatures[0].Protected
	kid, alg := header.KeyID, header.Algorithm
	if !boundedAuth(kid, 256) {
		fail(403, oidcDenied)
	}
	var chosen M
	for _, item := range a.signingKeys(jwks, kid) {
		k, _ := item.(M)
		if k["kid"] != kid {
			continue
		}
		if v, ok := k["use"]; ok && v != "sig" {
			continue
		}
		if v, ok := k["alg"]; ok && v != alg {
			continue
		}
		if !(alg == "ES256" && k["kty"] == "EC" && k["crv"] == "P-256" || alg == "RS256" && k["kty"] == "RSA") {
			continue
		}
		if chosen != nil {
			fail(403, oidcDenied)
		}
		chosen = k
	}
	var verify jose.JSONWebKey
	if chosen == nil || json.Unmarshal([]byte(jsonText(chosen)), &verify) != nil || !verify.Valid() || !verify.IsPublic() {
		fail(403, oidcDenied)
	}
	rawClaims, err := signed.Verify(verify.Key)
	if err != nil {
		fail(403, oidcDenied)
	}
	c := authObject(rawClaims)
	if c["iss"] != a.issuer || !(c["aud"] == aud || authContains(c["aud"], aud)) {
		fail(403, oidcDenied)
	}
	for _, k := range required {
		if c[k] == nil {
			fail(403, oidcDenied)
		}
	}
	t := time.Now().Unix()
	if jwtTime(c, "exp") <= t || jwtTime(c, "iat") > t {
		fail(403, oidcDenied)
	}
	if _, exists := c["nbf"]; exists && jwtTime(c, "nbf") > t {
		fail(403, oidcDenied)
	}
	return c
}

func (a *Auth) accessClaims(access any, ep map[string]string) M {
	return a.claims(access, ep["jwks_uri"], "authenticated", true, "sub", "client_id", "groups")
}

type accountIdentity struct {
	sub, sid, refresh string
	issued, expires   int64
}

func (a *Auth) exchange(code string, pending M) accountIdentity {
	ep := a.endpoints()
	tokens := a.fetchAccount(ep["token_endpoint"], url.Values{
		"grant_type": {"authorization_code"}, "client_id": {a.client}, "client_secret": {a.secret},
		"code": {code}, "redirect_uri": {a.redirect}, "code_verifier": {str(pending["verifier"])},
	}, "")
	id := a.claims(tokens["id_token"], ep["jwks_uri"], a.client, false, "sub", "nonce")
	sub := str(id["sub"])
	azp, hasAZP := id["azp"]
	aud, _ := id["aud"].([]any)
	if !boundedAuth(id["sub"], 512) || id["nonce"] != pending["nonce"] || hasAZP && azp != a.client || len(aud) > 1 && !hasAZP {
		fail(403, "La respuesta de identidad no corresponde a este acceso.")
	}
	c := a.accessClaims(tokens["access_token"], ep)
	if c["sub"] != sub || c["client_id"] != a.client || !authContains(c["groups"], a.group) {
		fail(403, "Esta cuenta necesita acceso al grupo de TripPanel.")
	}
	access := str(tokens["access_token"])
	if hash, ok := id["at_hash"]; ok {
		sum := sha256.Sum256([]byte(access))
		if hash != base64.RawURLEncoding.EncodeToString(sum[:16]) {
			fail(403, "El token de acceso no corresponde a la identidad.")
		}
	}
	if info := a.fetchAccount(ep["userinfo_endpoint"], nil, access); info["sub"] != sub {
		fail(403, "No se pudo confirmar la identidad con Account.")
	}
	result := accountIdentity{sub: sub, issued: min(jwtTime(id, "iat"), jwtTime(c, "iat")), expires: min(jwtTime(id, "exp"), jwtTime(c, "exp"), time.Now().Unix()+int64(a.ttl))}
	if boundedAuth(id["sid"], 512) {
		result.sid = str(id["sid"])
	} else if boundedAuth(c["session_id"], 512) {
		result.sid = str(c["session_id"])
	}
	if boundedAuth(tokens["refresh_token"], 4096) {
		result.refresh = str(tokens["refresh_token"])
	}
	return result
}

// Keep any rotated refresh even on a transient validation error. An unavailable
// provider is distinct from a grant explicitly rejected by Account.
func (a *Auth) renew(sub, refresh string) (verdict, rotated, access string) {
	verdict = "unavailable"
	defer func() {
		if v := recover(); v != nil {
			if _, ok := v.(Problem); !ok {
				panic(v)
			}
		}
	}()
	ep := a.endpoints()
	status, tokens := a.accountRequest(ep["token_endpoint"], url.Values{"grant_type": {"refresh_token"}, "client_id": {a.client}, "client_secret": {a.secret}, "refresh_token": {refresh}}, "")
	if status == 400 || status == 403 {
		return "denied", "", ""
	}
	if status != 200 || !boundedAuth(tokens["refresh_token"], 4096) {
		return
	}
	rotated = str(tokens["refresh_token"])
	c := a.accessClaims(tokens["access_token"], ep)
	if c["client_id"] != a.client {
		return "denied", rotated, ""
	}
	access = str(tokens["access_token"])
	if c["sub"] != sub || !authContains(c["groups"], a.group) {
		return "denied", rotated, access
	}
	return "ok", rotated, access
}

func (a *Auth) logout(access string) bool {
	if access == "" || a.logoutUnsupported.Load() {
		return false
	}
	status, _ := a.accountRequest(a.internal+a.path+"/logout?scope=local", url.Values{}, access)
	if status == 403 {
		a.logoutUnsupported.Store(true)
	}
	return status >= 200 && status < 300
}
