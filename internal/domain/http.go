package domain

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"golang.org/x/sys/unix"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime/debug"
	"strconv"
	"strings"
	"time"
)

//go:embed translations.json
var translations []byte

//go:embed fr.json
var french []byte

//go:embed de.json
var german []byte

var english = decode(translations)
var messages = map[string]M{"en": english, "fr": decode(french), "de": decode(german)}

// PreferredLanguage keeps the HTML, demo and API messages in the same
// language on return from Account. Explicit route choices are handled first
// by the callers. Only hosted UI preferences can override the local fallback.
func PreferredLanguage(r *http.Request) string {
	name := ""
	switch r.Host {
	case "trippanel.kaicorplabs.com":
		name = "kc_ui_lang"
	case "127.0.0.1:4368":
		name = "kc_review_lang"
	}
	if name != "" {
		if prefs := r.CookiesNamed(name); len(prefs) == 1 && SupportedLanguage(prefs[0].Value) {
			return prefs[0].Value
		}
	}
	if c, err := r.Cookie("tp_lang"); err == nil && SupportedLanguage(c.Value) {
		return c.Value
	}
	return "es"
}

func SupportedLanguage(lang string) bool { return lang == "es" || messages[lang] != nil }

func Translate(lang, s string) string {
	if words := messages[lang]; words != nil {
		if t, ok := words[s].(string); ok {
			return t
		}
		return translatedTemplate(s, words)
	}
	return s
}
func (q *Request) t(s string) string { return Translate(q.Lang, s) }
func (q *Request) checkOrigin() {
	origins := q.R.Header.Values("Origin")
	if len(origins) == 0 {
		return
	}
	origin := origins[0]
	allowed := q.App.Auth.Origin
	if len(origins) == 1 {
		if allowed != "" && origin == allowed {
			return
		}
		u, err := url.Parse(origin)
		if allowed == "" && err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.User == nil && u.Host == q.R.Host && u.Path == "" && u.RawQuery == "" && u.Fragment == "" {
			return
		}
	}
	fail(403, "Origen no permitido.")
}
func (a *App) writable() bool {
	if a.opened != nil {
		info, err := os.Stat(a.Path)
		if err != nil || !os.SameFile(info, a.opened) || info.Size() < 100 {
			return false
		}
	}
	if unix.Access(a.Path, unix.W_OK) != nil || unix.Access(filepath.Dir(a.Path), unix.W_OK|unix.X_OK) != nil {
		return false
	}
	for _, suffix := range []string{"-shm", "-wal", "-journal"} {
		if err := unix.Access(a.Path+suffix, unix.W_OK); err != nil && !os.IsNotExist(err) {
			return false
		}
	}
	return true
}

var uploadPath = regexp.MustCompile(`^/api/trips/[^/]+/(documents|imports|mail/import|migrations|bookings|import-batches/[^/]+/[0-9]{1,2}|bookings/[^/]+/wallet)$`)
var uploadSlots = make(chan struct{}, 2)

func (a *App) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	q := &Request{App: a, R: r, W: w, Lang: PreferredLanguage(r), Write: r.Method == "POST", Status: 200}
	if lang := r.URL.Query()["lang"]; (r.URL.Path == "/demo" || strings.HasPrefix(r.URL.Path, "/s/")) && len(lang) == 1 && SupportedLanguage(lang[0]) {
		q.Lang = lang[0]
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	defer func() {
		if q.temporary != nil {
			q.temporary.Close()
		}
		if q.Tx != nil {
			q.Tx.Rollback()
		}
		if err := recover(); err != nil {
			if r.Context().Err() != nil {
				return
			}
			p, ok := err.(Problem)
			if !ok {
				log.Printf("TripPanel: %T\n%s", err, debug.Stack())
				p = Problem{Status: 500, Message: "No se pudo completar la operación."}
			}
			q.Status = p.Status
			h := q.W.Header()
			h.Del("Content-Disposition")
			h.Del("Location")
			h.Set("Content-Type", "application/json")
			if r.URL.Path == "/api/auth/callback" {
				title := q.t("Acceso a TripPanel")
				q.send(q.File([]byte(fmt.Sprintf(`<!doctype html><html lang="%s"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>%s</title><main><h1>%s</h1><p>%s</p><a href="/">%s</a></main></html>`, q.Lang, title, title, html.EscapeString(q.t(p.Message)), q.t("Volver a TripPanel"))), "text/html; charset=utf-8", ""))
				return
			}
			payload := M{"error": q.t(p.Message)}
			if p.Review != nil {
				payload["review"] = p.Review
			}
			q.send(payload)
		}
	}()
	path := r.URL.EscapedPath()
	if r.Method != "GET" && r.Method != "HEAD" && !q.Write {
		fail(405, "Método no permitido.")
	}
	if path == "/healthz" && !q.Write {
		ctx, cancel := context.WithTimeout(r.Context(), time.Second)
		defer cancel()
		if !a.writable() {
			q.Status = 503
		} else if _, err := a.DB.ExecContext(ctx, schemaCheck); err != nil {
			q.Status = 503
		}
		if q.Status == 503 {
			q.send(M{"status": "unavailable"})
		} else {
			q.send(M{"status": "ok"})
		}
		return
	}
	if !a.writable() {
		fail(503, "El almacén de viajes no está disponible.")
	}
	auth := strings.HasPrefix(path, "/api/auth/") || strings.HasPrefix(path, "/oauth/") || strings.HasPrefix(path, "/.well-known/") || path == "/mcp"
	if q.Write {
		if uploadPath.MatchString(path) || r.ContentLength > 256<<10 {
			select {
			case uploadSlots <- struct{}{}:
				defer func() { <-uploadSlots }()
			default:
				fail(429, "Hay otros archivos en proceso. Puedes continuar el envío en un momento.")
			}
		}
	}
	// Slow authentication clients must finish uploading before acquiring SQLite's writer lock.
	if auth && q.Write && r.ContentLength > 0 {
		if r.ContentLength > 6<<20 {
			fail(413, "Petición vacía o demasiado grande.")
		}
		raw, err := io.ReadAll(io.LimitReader(r.Body, r.ContentLength))
		if err != nil || int64(len(raw)) != r.ContentLength {
			fail(400, "Petición no válida.")
		}
		r.Body = io.NopCloser(bytes.NewReader(raw))
	}
	if !auth && q.Write {
		q.Data = q.ReadJSON()
	}
	if (!auth && strings.HasPrefix(path, "/api/")) || r.URL.Path == mcpAuthorize || r.URL.Path == accountCallback {
		q.checkBrowser()
	}
	q.Reopen()
	var out any
	if auth {
		out = q.AuthRoute()
	} else {
		out = q.route(path)
	}
	if q.Tx != nil {
		check(q.Tx.Commit())
		q.Tx = nil
	}
	if q.Lang != "es" && !auth {
		if len(q.Action) == 0 {
			v := obj(out)
			localizeFields(q.Lang, v["imports"])
			localizeFields(q.Lang, v["connections"])
		} else {
			switch q.Action[0] {
			case "pending-imports", "import-batches", "migrations", "pastes", "imports":
				localizeFields(q.Lang, out)
			}
		}
	}
	q.send(out)
}
func (q *Request) send(out any) {
	var b []byte
	switch v := out.(type) {
	case *os.File:
		info, err := v.Stat()
		check(err)
		q.W.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
		q.W.WriteHeader(q.Status)
		if q.R.Method != "HEAD" {
			_, _ = io.Copy(q.W, v)
		}
		return
	case nil:
	case []byte:
		b = v
	case string:
		b = []byte(v)
	default:
		var err error
		b, err = json.Marshal(v)
		check(err)
	}
	if q.Status != http.StatusNoContent {
		q.W.Header().Set("Content-Length", strconv.Itoa(len(b)))
	}
	q.W.WriteHeader(q.Status)
	if q.R.Method != "HEAD" && len(b) > 0 {
		_, _ = q.W.Write(b)
	}
}
func (q *Request) route(path string) any {
	p := strings.Split(strings.Trim(path, "/"), "/")
	if !q.Write {
		if path == "/demo" {
			return q.Example()
		}
		if path == "/demo/billete-ferry.pdf" {
			return q.File(resource("fixtures/billete-ferry.pdf"), "application/pdf", q.t("ejemplo-ferry.pdf"))
		}
		if p[0] == "s" && (len(p) == 2 || len(p) == 3 && p[2] == "calendar.ics") {
			q.Trip = str(q.One("SELECT id FROM trips WHERE share=?", p[1])["id"])
			if q.Trip == "" {
				fail(404, "El enlace no está disponible.")
			}
			if len(p) == 3 {
				return q.Calendar()
			}
			return q.Summary(true)
		}
	}
	if p[0] != "api" {
		fail(404, "Página no disponible.")
	}
	q.Session = q.AuthSession(q.Write && path == "/api/session")
	if path == "/api/session" && (q.Write || q.App.Auth.Origin != "" || q.R.URL.Query().Get("device") == "1") {
		v := q.SessionInfo()
		if q.Write {
			v["trips"] = q.Trips()
		}
		return v
	}
	if path == "/api/flight-history" && !q.Write {
		return q.History()
	}
	if q.Write {
		switch path {
		case "/api/demo", "/api/trips":
			return M{"id": q.CreateTrip(q.Data, path == "/api/demo")}
		case "/api/join":
			token := digest(field(q.Data, "token", 160, true))
			row := q.One("SELECT trip FROM members WHERE invite=?", token)
			if row == nil {
				fail(404, "La invitación ya se usó o no está disponible.")
			}
			if q.One("SELECT 1 FROM members WHERE trip=? AND session=?", row["trip"], q.Session) != nil {
				fail(409, "Ya formas parte del viaje con esta sesión.")
			}
			q.Exec("UPDATE members SET session=?, invite=NULL WHERE invite=?", q.Session, token)
			return M{"id": row["trip"]}
		}
	}
	if len(p) > 1 && p[1] == "credentials" {
		q.Action = p[1:]
		return q.Credentials()
	}
	if len(p) < 3 || p[1] != "trips" {
		fail(404, "Ruta desconocida.")
	}
	q.SelectTrip(p[2])
	q.Action = p[3:]
	return q.TripRoute()
}
func (q *Request) TripRoute() any {
	a := q.Action
	if len(a) == 0 && !q.Write {
		if q.R.URL.RawQuery == "check=access" {
			return M{"me": q.Member["id"], "documentVersion": q.documentVersion()}
		}
		v := q.TripView()
		q.addWorkspaceDetails(v)
		return v
	}
	path := strings.Join(a, "/")
	if !q.Write {
		switch path {
		case "share/preview":
			q.Owner()
			return q.Summary(false)
		case "offline", "offline.zip", "export.zip", "itinerary.pdf":
			return q.Download(path)
		case "pending-imports":
			entries, more := q.PendingImports(q.pageNumber())
			return M{"entries": entries, "more": more}
		}
	} else {
		switch path {
		case "invite":
			return q.Invite()
		case "access":
			return q.changeAccess()
		case "share":
			q.Owner()
			var token any
			if q.Data["revoke"] != true {
				token = key()
			}
			q.Exec("UPDATE trips SET share=? WHERE id=?", token, q.Trip)
			return M{"share": token}
		case "settings":
			return q.settings()
		case "delete":
			return q.deleteTrip()
		}
		if len(a) == 2 && a[0] == "replay" {
			q.Replay(a[1])
			return M{}
		}
	}
	if len(a) > 0 {
		if len(a) == 3 && a[0] == "bookings" && a[2] == "source" && !q.Write {
			return q.ImportRoute()
		}
		switch a[0] {
		case "tabup":
			if q.Write && len(a) == 2 {
				return q.tabUpTransfer(a[1])
			}
		case "credentials":
			return q.Credentials()
		case "bookings", "documents", "connection-estimate", "ticket-times", "proposals", "booking-changes", "changes", "connections", "day-route":
			return q.BookingRoute()
		case "mail", "mail-rule":
			return q.MailRoute()
		case "notifications", "device-push":
			return q.NotifyRoute()
		case "imports", "pastes", "import-batches", "migrations":
			return q.ImportRoute()
		case "notes", "costs", "checklist":
			return q.organize()
		case "duplicate", "planned", "checklist-templates":
			return q.copyRoute()
		case "ideas":
			if q.Write {
				return q.ideaRoute()
			}
		}
	}
	fail(404, "Ruta desconocida.")
	return nil
}
