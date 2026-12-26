// Package web serves the public, immutable frontend. The domain owns all data,
// permissions, bearer links, OAuth flows and generated documents.
package web

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"

	"github.com/Ulzuhan/trippanel/internal/domain"
)

// Config only lists public assets. API requests stay inside this process.
type Config struct {
	Handler http.Handler
	Origin  string
	Tiles   string
	TabUp   string
	Pages   map[string]string
	Assets  map[string][2]string
}

type asset struct {
	data       []byte
	mime       string
	compressed []byte
}

type site struct {
	host   string
	secure bool
	tiles  string
	tabUp  string
	pages  map[string]asset
	assets map[string]asset
	domain http.Handler
}

var loopback = regexp.MustCompile(`(?i)^(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?$`)

func New(cfg Config, dir string) (http.Handler, error) {
	if cfg.Handler == nil {
		return nil, fmt.Errorf("missing domain handler")
	}
	s := &site{
		pages: make(map[string]asset), assets: make(map[string]asset),
		domain: cfg.Handler, tabUp: cfg.TabUp,
	}
	if cfg.Origin != "" {
		u, err := url.Parse(cfg.Origin)
		if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
			return nil, fmt.Errorf("invalid TripPanel origin")
		}
		s.host, s.secure = u.Host, u.Scheme == "https"
	}
	if cfg.Tiles != "" {
		s.tiles = " " + cfg.Tiles // Validated HTTPS origin from street_map_config.
	}
	for _, lang := range []string{"es", "en", "fr", "de"} {
		html := cfg.Pages[lang]
		if !strings.Contains(html, "/horizon.js") {
			return nil, fmt.Errorf("missing React entry in %s page", lang)
		}
		s.pages[lang] = asset{data: []byte(html), mime: "text/html; charset=utf-8"}
	}

	// Resolve only the explicit manifest at startup, confined to the public
	// directory even for symlinks. Never join a request path to a filename.
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	for route, entry := range cfg.Assets {
		if route == "/" {
			continue
		}
		name, mime := entry[0], entry[1]
		if !fs.ValidPath(name) || !strings.HasPrefix(route, "/") || mime == "" {
			return nil, fmt.Errorf("invalid asset entry %q", route)
		}
		data, err := root.ReadFile(name)
		if err != nil {
			return nil, fmt.Errorf("loading %s: %w", route, err)
		}
		if !strings.HasPrefix(mime, "image/") && !strings.HasPrefix(mime, "font/") {
			mime += "; charset=utf-8"
		}
		item := asset{data: data, mime: mime}
		// Compress each public script, dictionary and map once, never a
		// personalized response or a download from the domain service.
		if len(data) > 1024 && (strings.HasPrefix(mime, "text/") || strings.HasPrefix(mime, "application/json")) {
			var buf bytes.Buffer
			writer := gzip.NewWriter(&buf)
			if _, err := writer.Write(data); err != nil {
				return nil, err
			}
			if err := writer.Close(); err != nil {
				return nil, err
			}
			if buf.Len() < len(data) {
				item.compressed = buf.Bytes()
			}
		}
		s.assets[route] = item
	}
	if len(s.assets["/horizon.js"].data) == 0 {
		return nil, fmt.Errorf("missing React bundle (npm run build:web)")
	}
	return s, nil
}

// The HTML language is an explicit preference, never inferred from geography.
func language(r *http.Request, w http.ResponseWriter, secure bool) string {
	if strings.Count(r.URL.RawQuery, "&") < 32 {
		var values []string
		for _, field := range strings.Split(r.URL.RawQuery, "&") {
			key, val, _ := strings.Cut(field, "=")
			name, _ := url.QueryUnescape(key)
			if name == "lang" && val != "" {
				value, _ := url.QueryUnescape(val)
				values = append(values, value)
			}
		}
		if len(values) == 1 && domain.SupportedLanguage(values[0]) {
			http.SetCookie(w, &http.Cookie{
				Name: "tp_lang", Value: values[0], Path: "/", MaxAge: 365 * 24 * 3600,
				HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: secure,
			})
			return values[0]
		}
	}
	return domain.PreferredLanguage(r)
}

func (s *site) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := r.URL.EscapedPath()
	if s.host == "" && !loopback.MatchString(r.Host) {
		problem(w, r, 403, "Usa la dirección local de TripPanel.")
		return
	}
	if s.host != "" && !strings.EqualFold(s.host, r.Host) && !(loopback.MatchString(r.Host) && path == "/healthz" && r.Method == "GET") {
		problem(w, r, 403, "Usa el origen configurado para TripPanel.")
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead || dynamic(path) {
		setSecurity(w.Header(), "")
		r.Header.Del("X-Forwarded-Host")
		r.Header.Del("Forwarded")
		if r.Method != "POST" || r.ContentLength < 0 || r.ContentLength > bodyLimit(path) {
			r.Body, r.ContentLength, r.TransferEncoding = http.NoBody, 0, nil
		}
		s.domain.ServeHTTP(w, r)
		return
	}
	a, static := s.assets[path]
	var imageOrigins string
	if path == "/" {
		a = s.pages[language(r, w, s.secure)]
		imageOrigins = s.tiles
	} else if !static {
		problem(w, r, 404, "Página no disponible.")
		return
	}
	setSecurity(w.Header(), imageOrigins)
	if path == "/" && s.tabUp != "" {
		h := w.Header()
		h.Set("Content-Security-Policy", strings.Replace(h.Get("Content-Security-Policy"), "connect-src 'self';", "connect-src 'self' "+s.tabUp+"/api/trippanel;", 1))
	}
	w.Header().Set("Content-Type", a.mime)
	if a.compressed != nil {
		w.Header().Add("Vary", "Accept-Encoding")
		if acceptsGzip(r.Header.Values("Accept-Encoding")) {
			w.Header().Set("Content-Encoding", "gzip")
			a.data = a.compressed
		}
	}
	w.Header().Set("Content-Length", strconv.Itoa(len(a.data)))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(a.data)
	}
}

func acceptsGzip(values []string) bool {
	for _, value := range values {
		for field := range strings.SplitSeq(value, ",") {
			coding, params, weighted := strings.Cut(field, ";")
			if !strings.EqualFold(strings.TrimSpace(coding), "gzip") {
				continue
			}
			if !weighted {
				return true
			}
			name, weight, _ := strings.Cut(params, "=")
			q, err := strconv.ParseFloat(strings.TrimSpace(weight), 64)
			return strings.EqualFold(strings.TrimSpace(name), "q") && err == nil && q > 0 && q <= 1
		}
	}
	return false
}

func dynamic(path string) bool {
	switch path {
	case "/healthz", "/demo", "/demo/billete-ferry.pdf", "/mcp", "/api":
		return true
	}
	return strings.HasPrefix(path, "/api/") || strings.HasPrefix(path, "/s/") ||
		strings.HasPrefix(path, "/oauth/") || strings.HasPrefix(path, "/.well-known/")
}

func problem(w http.ResponseWriter, r *http.Request, status int, message string) {
	setSecurity(w.Header(), "")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		_ = json.NewEncoder(w).Encode(map[string]string{"error": domain.Translate(domain.PreferredLanguage(r), message)})
	}
}

func setSecurity(h http.Header, imageOrigins string) {
	h.Set("Cache-Control", "no-store")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'; worker-src 'self'; manifest-src 'self'; img-src 'self' data:"+imageOrigins+"; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
}
