package web

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func fixture(t *testing.T) (Config, string) {
	t.Helper()
	dir := t.TempDir()
	for _, file := range []string{"horizon.js", "guide.html", "font.woff2", "private.txt"} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(file), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return Config{
		Handler: http.NotFoundHandler(),
		Tiles:   "https://tiles.example",
		Pages:   map[string]string{"es": "es /horizon.js", "en": "en /horizon.js", "fr": "fr /horizon.js", "de": "de /horizon.js"},
		Assets: map[string][2]string{
			"/":                 {"index.html", "text/html"},
			"/horizon.js":       {"horizon.js", "text/javascript"},
			"/guia-filipinas":   {"guide.html", "text/html"},
			"/fonts/font.woff2": {"font.woff2", "font/woff2"},
		},
	}, dir
}

func handler(t *testing.T, cfg Config, dir string) http.Handler {
	t.Helper()
	h, err := New(cfg, dir)
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func serve(h http.Handler, req *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w
}

func TestFrontend(t *testing.T) {
	cfg, dir := fixture(t)
	h := handler(t, cfg, dir)
	// Nothing in this test, including misses, should hit a disk or a backend.
	if err := os.Remove(filepath.Join(dir, "horizon.js")); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct{ route, mime, body string }{
		{"/", "text/html; charset=utf-8", cfg.Pages["es"]},
		{"/guia-filipinas", "text/html; charset=utf-8", "guide.html"},
		{"/horizon.js?lang=en", "text/javascript; charset=utf-8", "horizon.js"},
		{"/fonts/font.woff2", "font/woff2", "font.woff2"},
	} {
		for _, method := range []string{"GET", "HEAD"} {
			r := httptest.NewRequest(method, "http://localhost:8765"+test.route, nil)
			w := serve(h, r)
			header := w.Header()
			if w.Code != 200 || header.Get("Content-Type") != test.mime || header.Get("Content-Length") != strconv.Itoa(len(test.body)) {
				t.Fatalf("%s %s: %d %v", method, test.route, w.Code, header)
			}
			if method == "GET" && w.Body.String() != test.body || method == "HEAD" && w.Body.Len() != 0 {
				t.Fatalf("%s %s: %s", method, test.route, w.Body)
			}
			csp := header.Get("Content-Security-Policy")
			if !strings.Contains(csp, "frame-ancestors 'none'") || (test.route == "/") != strings.Contains(csp, "img-src 'self' data: "+cfg.Tiles) ||
				header.Get("Cache-Control") != "no-store" || header.Get("Referrer-Policy") != "no-referrer" ||
				header.Get("X-Content-Type-Options") != "nosniff" || header.Get("Set-Cookie") != "" {
				t.Fatalf("%s: %v", test.route, header)
			}
		}
	}
	for _, path := range []string{"/index.html", "/private.txt", "/guide.html", "/../go.mod", "//horizon.js", "/%68orizon.js", "/fonts/", "/horizon.js.map", "/.data/trippanel.sqlite3"} {
		w := serve(h, httptest.NewRequest("GET", "http://127.0.0.1"+path, nil))
		if w.Code != 404 || strings.Contains(w.Body.String(), path) {
			t.Errorf("path %q got %d %s", path, w.Code, w.Body)
		}
	}
	if w := serve(h, httptest.NewRequest("GET", "http://invalid.example/horizon.js", nil)); w.Code != 403 {
		t.Fatalf("invalid local host: %d", w.Code)
	}
}

func TestStaticCompression(t *testing.T) {
	cfg, dir := fixture(t)
	body := strings.Repeat("TripUI", 900)
	if err := os.WriteFile(filepath.Join(dir, "horizon.js"), []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	h := handler(t, cfg, dir)
	for _, encoding := range []string{"gzip, br", "gzip;q=0.8", "gzip;q=0", "identity", ""} {
		req := httptest.NewRequest("GET", "http://localhost/horizon.js", nil)
		req.Header.Set("Accept-Encoding", encoding)
		w := serve(h, req)
		compressed := encoding == "gzip, br" || encoding == "gzip;q=0.8"
		if w.Header().Get("Vary") != "Accept-Encoding" || (w.Header().Get("Content-Encoding") == "gzip") != compressed ||
			w.Header().Get("Content-Length") != strconv.Itoa(w.Body.Len()) {
			t.Fatalf("%q: %v", encoding, w.Header())
		}
		var reader io.Reader = w.Body
		if compressed {
			z, err := gzip.NewReader(reader)
			if err != nil {
				t.Fatal(err)
			}
			defer z.Close()
			reader = z
		}
		got, err := io.ReadAll(reader)
		if err != nil || string(got) != body {
			t.Fatalf("unexpected content for %q", encoding)
		}
	}
}

func TestBundleAndRootConfinement(t *testing.T) {
	cfg, dir := fixture(t)
	delete(cfg.Assets, "/horizon.js")
	if _, err := New(cfg, dir); err == nil {
		t.Fatal("missing bundle allowed")
	}
	outside := filepath.Join(t.TempDir(), "db")
	if err := os.WriteFile(outside, []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "escape.js")); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"escape.js", "../db", "missing.js"} {
		cfg.Assets["/horizon.js"] = [2]string{name, "text/javascript"}
		if _, err := New(cfg, dir); err == nil {
			t.Errorf("allowed %q", name)
		}
	}
}

func TestLanguageAndOrigin(t *testing.T) {
	cfg, dir := fixture(t)
	cfg.Origin = "https://trips.example:443"
	h := handler(t, cfg, dir)
	for _, test := range []struct {
		query, cookie, lang string
		save                bool
	}{
		{"", "", "es", false},
		{"lang=%65n", "", "en", true},
		{"lang=es", "en", "es", true},
		{"lang=fr", "es", "fr", true}, {"lang=de", "fr", "de", true}, {"", "de", "de", false},
		{"lang=en&lang=es", "", "es", false},
		{"lang=es&lang=es", "en", "en", false},
		{"lang=es&lang=", "en", "es", true},
		{"lang=zz", "en", "en", false},
		{strings.Repeat("x&", 32) + "lang=en", "", "es", false},
	} {
		r := httptest.NewRequest("GET", cfg.Origin+"/?"+test.query, nil)
		r.Header.Set("Cookie", "tp_lang="+test.cookie)
		r.Header.Set("Accept-Language", "en")
		w := serve(h, r)
		cookies := w.Result().Cookies()
		if w.Code != 200 || w.Body.String() != cfg.Pages[test.lang] || (len(cookies) == 1) != test.save {
			t.Fatalf("query %q: %d, %s, %v", test.query, w.Code, w.Body, cookies)
		}
		if test.save {
			c := cookies[0]
			if c.Name != "tp_lang" || c.Value != test.lang || !c.Secure || !c.HttpOnly || c.Path != "/" || c.MaxAge != 31536000 || c.SameSite != http.SameSiteLaxMode {
				t.Errorf("bad cookie %v", c)
			}
		}
	}
	for _, host := range []string{"localhost", "trips.example", "trips.example.invalid:443"} {
		w := serve(h, httptest.NewRequest("GET", "https://"+host+"/", nil))
		if w.Code != 403 {
			t.Errorf("accepted %s", host)
		}
	}
}

func withDomain(t *testing.T, f http.HandlerFunc) http.Handler {
	t.Helper()
	cfg, dir := fixture(t)
	cfg.Handler = f
	return handler(t, cfg, dir)
}

func TestDynamicRoutes(t *testing.T) {
	h := withDomain(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "localhost:8888" {
			t.Errorf("host %q", r.Host)
		}
		w.WriteHeader(503)
		_, _ = io.WriteString(w, r.URL.RequestURI())
	})
	for _, path := range []string{"/healthz", "/demo?paso=1", "/demo/billete-ferry.pdf", "/s/key?lang=en", "/s/key/calendar.ics", "/mcp", "/.well-known/oauth-protected-resource/mcp", "/oauth/authorize?state=x%2Fy&scope=read", "/api/trips/key/offline.zip"} {
		w := serve(h, httptest.NewRequest("GET", "http://localhost:8888"+path, nil))
		if w.Code != 503 || w.Body.String() != path {
			t.Errorf("%q: %d %s", path, w.Code, w.Body)
		}
	}
}

func TestOAuthAndMCP(t *testing.T) {
	const body = "grant_type=authorization_code&code=abc%2Bdef"
	const uri = "/oauth/token?state=a;b&raw=%2F"
	const host = "localhost:9443"
	headers := map[string]string{"Origin": "https://" + host, "Authorization": "Bearer fake", "Cookie": "one=a; two=b", "X-Forwarded-Proto": "https", "Content-Type": "application/x-www-form-urlencoded", "Mcp-Protocol-Version": "2025-06-18", "Accept": "application/json, text/event-stream"}
	h := withDomain(t, func(w http.ResponseWriter, r *http.Request) {
		b, err := io.ReadAll(r.Body)
		if err != nil || r.Method != "POST" || r.Host != host || r.URL.RequestURI() != uri || string(b) != body || r.ContentLength != int64(len(body)) {
			t.Errorf("request %s %s %s, body %q: %v", r.Method, r.Host, r.URL.RequestURI(), b, err)
		}
		for k, v := range headers {
			if r.Header.Get(k) != v {
				t.Errorf("%s: %s", k, r.Header.Get(k))
			}
		}
		if r.Header.Get("X-Forwarded-Host") != "" || r.Header.Get("Forwarded") != "" {
			t.Error("untrusted forwarded hosts")
		}
		w.Header().Add("Set-Cookie", "a=foo; HttpOnly; Secure")
		w.Header().Add("Set-Cookie", "b=bar; SameSite=Lax")
		w.Header().Set("Location", "/oauth/authorize")
		w.Header().Set("WWW-Authenticate", `Bearer realm="TripPanel"`)
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(401)
		_, _ = io.WriteString(w, `{"error":"invalid_client"}`)
	})
	r := httptest.NewRequest("POST", "https://"+host+uri, strings.NewReader(body))
	for k, v := range headers {
		r.Header.Set(k, v)
	}
	r.Header.Set("Connection", "Origin, Authorization, Cookie")
	r.Header.Set("X-Forwarded-Host", "outside.example")
	r.Header.Set("Forwarded", "host=outside.example")
	w := serve(h, r)
	if w.Code != 401 || w.Body.String() != `{"error":"invalid_client"}` || len(w.Header().Values("Set-Cookie")) != 2 ||
		w.Header().Get("Location") != "/oauth/authorize" || w.Header().Get("WWW-Authenticate") != `Bearer realm="TripPanel"` || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("%d, %v, %s", w.Code, w.Header(), w.Body)
	}
}

func TestLimits(t *testing.T) {
	h := withDomain(t, func(w http.ResponseWriter, r *http.Request) {
		n, err := io.Copy(io.Discard, r.Body)
		if err != nil || n != r.ContentLength || len(r.TransferEncoding) != 0 {
			t.Errorf("domain read %d bytes, expected %d: %v", n, r.ContentLength, err)
		}
		if n == 0 {
			w.WriteHeader(413)
		}
	})
	for path, limit := range map[string]int64{"/api/session": 6 << 20, "/oauth/token": 8192, "/oauth/register": 8192, "/api/auth/backchannel": 65536} {
		for _, size := range []int64{-1, limit, limit + 1} {
			r := httptest.NewRequest("POST", "http://localhost"+path, strings.NewReader(strings.Repeat("x", int(limit))))
			r.ContentLength = size
			if size < 0 {
				r.TransferEncoding = []string{"chunked"}
			}
			w := serve(h, r)
			if (size == limit && w.Code != 200) || (size != limit && w.Code != 413) {
				t.Errorf("%s (%d): %d", path, size, w.Code)
			}
		}
	}
}
