package domain

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func localDomain(t *testing.T) (*App, *http.Cookie, string) {
	t.Helper()
	app, err := NewApp(filepath.Join(t.TempDir(), "trip #1.sqlite3"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { app.DB.Close() })
	session := requestDomain(app, nil, "POST", "/api/session", "{}")
	cookies := session.Result().Cookies()
	if session.Code != 200 || len(cookies) != 1 || cookies[0].Name != "tp_session" || cookies[0].SameSite != http.SameSiteStrictMode || !cookies[0].HttpOnly || cookies[0].Path != "/" || cookies[0].MaxAge != 30*86400 {
		t.Fatalf("unexpected session %d %#v", session.Code, cookies)
	}
	created := requestDomain(app, cookies[0], "POST", "/api/demo", "{}")
	id := str(decode(created.Body.Bytes())["id"])
	if created.Code != 200 || id == "" {
		t.Fatalf("demo: %s", created.Body)
	}
	return app, cookies[0], id
}

func requestDomain(app *App, cookie *http.Cookie, method, path, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if cookie != nil {
		req.AddCookie(cookie)
	}
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	app.ServeHTTP(rec, req)
	return rec
}

func TestRequiredStoreAndHealth(t *testing.T) {
	a, c, _ := localDomain(t)
	t.Setenv("TRIPPANEL_REQUIRE_EXISTING_DB", "1")
	other := filepath.Join(t.TempDir(), "other.db")
	if db, err := OpenDB(other); err == nil {
		db.Close()
		t.Fatal("created a missing database")
	}
	if _, err := os.Stat(other); !os.IsNotExist(err) {
		t.Fatal("created a file in strict mode")
	}
	db, err := sql.Open("sqlite", other)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec("CREATE TABLE unrelated(id)"); err != nil {
		t.Fatal(err)
	}
	db.Close()
	if db, err := OpenDB(other); err == nil {
		db.Close()
		t.Fatal("accepted an unrelated database")
	}
	if rec := requestDomain(a, nil, "GET", "/healthz", ""); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	if err := os.Rename(a.Path, a.Path+".original"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(a.Path, make([]byte, 1024), 0600); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/healthz", "/api/flight-history"} {
		if rec := requestDomain(a, c, "GET", path, ""); rec.Code != 503 {
			t.Fatal(path, rec.Code)
		}
	}
}

func TestLiveBackupRestore(t *testing.T) {
	a, c, id := localDomain(t)
	rec := requestDomain(a, c, "POST", "/api/trips/"+id+"/share", "{}")
	token := str(decode(rec.Body.Bytes())["share"])
	if token == "" {
		t.Fatal(rec.Code)
	}
	dir := t.TempDir()
	backup := filepath.Join(dir, "snapshot.db")
	dest := filepath.Join(dir, "restored.db")
	if err := CopyDatabase(a.Path, backup, false); err != nil {
		t.Fatal(err)
	}
	if err := CopyDatabase(a.Path, backup, false); err == nil {
		t.Fatal("overwrote existing backup")
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		target := filepath.Join(dir, "busy"+suffix+".db")
		if err := os.WriteFile(target+suffix, nil, 0600); err != nil {
			t.Fatal(err)
		}
		if err := CopyDatabase(backup, target, true); err == nil {
			t.Fatal("ignored " + suffix)
		}
	}
	if err := CopyDatabase(backup, dest, true); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TRIPPANEL_REQUIRE_EXISTING_DB", "1")
	restored, err := NewApp(dest)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.DB.Close()
	if rec := requestDomain(restored, c, "GET", "/api/trips/"+id, ""); rec.Code != 200 {
		t.Fatal(rec.Code)
	}
	if rec := requestDomain(restored, nil, "GET", "/s/"+token, ""); rec.Code != 404 {
		t.Fatal("share survived restore")
	}
	if rec := requestDomain(a, nil, "GET", "/s/"+token, ""); rec.Code != 200 {
		t.Fatal("source changed")
	}
}

func TestOfflineAndPublicScope(t *testing.T) {
	a, c, id := localDomain(t)
	const secret = "PRIVATE_NOTE_456882"
	const foreign = "OTHER_PERSON_456882"
	for member, body := range map[string]string{"alex": secret, "sam": foreign} {
		if _, err := a.DB.Exec("INSERT INTO trip_notes(trip,id,owner,title,body,day,shared,version) VALUES(?,?,?,?,?,'',0,1)", id, key(), member, "Title", body); err != nil {
			t.Fatal(err)
		}
	}
	root := "/api/trips/" + id + "/"
	token := str(decode(requestDomain(a, c, "POST", root+"share", "{}").Body.Bytes())["share"])
	for _, tc := range []struct {
		path             string
		selected, public bool
	}{
		{root + "offline", false, false}, {root + "offline?notes=all", true, false}, {root + "offline?notes=shared", false, false}, {root + "share/preview", false, true}, {"/s/" + token + "?lang=en", false, true},
		{"/s/" + token + "?lang=fr", false, true}, {"/s/" + token + "?lang=de", false, true},
	} {
		rec := requestDomain(a, c, "GET", tc.path, "")
		raw := rec.Body.String()
		if rec.Code != 200 || strings.Contains(raw, foreign) || strings.Contains(raw, secret) != tc.selected {
			t.Fatal("private scope", tc.path, rec.Code)
		}
		markup, _, script := strings.Cut(raw, "<script")
		if script == tc.public || strings.Contains(markup, "Costes del viaje") {
			t.Fatal("unexpected controls", tc.path)
		}
		if _, lang, found := strings.Cut(tc.path, "?lang="); found {
			cookies := rec.Result().Cookies()
			if len(cookies) != 1 || cookies[0].Name != "tp_lang" || cookies[0].Value != lang || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteLaxMode || !strings.Contains(markup, `lang="`+lang+`"`) {
				t.Fatal("language persistence")
			}
		}
	}
}

func TestInputOriginAndUnicode(t *testing.T) {
	a, c, _ := localDomain(t)
	for _, tc := range []struct {
		body, origin string
		status       int
	}{
		{`{"title":"\ud83d\ude80"}`, "http://example.com", 200},
		{`{"title":"\\ud800"}`, "", 200},
		{`{"title":"\ud800"}`, "", 400},
		{`{"title":"\udc00"}`, "", 400},
		{`{"title":"\ud800x\udc00"}`, "", 400},
		{`{}`, "https://elsewhere.example", 403},
		{`{}`, "null", 403},
	} {
		r := httptest.NewRequest("POST", "/api/session", strings.NewReader(tc.body))
		r.AddCookie(c)
		r.Header.Set("Content-Type", "application/json")
		if tc.origin != "" {
			r.Header.Set("Origin", tc.origin)
		}
		w := httptest.NewRecorder()
		a.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Fatal(tc, w.Code)
		}
	}
}

func TestSimultaneousPDF(t *testing.T) {
	for _, name := range []string{"pango-view", "pdfunite"} {
		if _, err := exec.LookPath(name); err != nil {
			t.Skip(name)
		}
	}
	a, c, id := localDomain(t)
	ready := make(chan struct{})
	results := make(chan *httptest.ResponseRecorder, 3)
	for range cap(results) {
		go func() { <-ready; results <- requestDomain(a, c, "GET", "/api/trips/"+id+"/itinerary.pdf", "") }()
	}
	close(ready)
	rendered := 0
	deadline := time.After(30 * time.Second)
	for range cap(results) {
		select {
		case r := <-results:
			if r.Code == 200 && bytes.HasPrefix(r.Body.Bytes(), []byte("%PDF-")) {
				rendered++
			} else if r.Code != 503 {
				t.Fatalf("unexpected response %d", r.Code)
			}
		case <-deadline:
			t.Fatal("PDF queue blocked")
		}
	}
	if rendered < 2 {
		t.Fatalf("rendered %d of 3", rendered)
	}
	if rec := requestDomain(a, nil, "GET", "/healthz", ""); rec.Code != 200 {
		t.Fatal("store still busy")
	}
}

func TestDuplicateRetryAndTripRemoval(t *testing.T) {
	q := bookingTestRequest(t)
	q.App.Auth = &Auth{}
	q.Data = M{"date": "2028-02-29", "title": "東京 & Madrid", "sections": []string{"itinerary", "notes"}}
	k := key()
	dest := q.duplicate(k)["id"]
	if dest == "" || dest == q.Trip || q.duplicate(k)["id"] != dest {
		t.Fatal("retry did not return the original destination")
	}
	q.Data["title"] = "Travelling again"
	bookingProblem(t, 409, func() { q.duplicate(k) })
	tables := strings.Fields(tripTables)
	for _, r := range q.Rows(`SELECT s.name FROM sqlite_schema s WHERE s.type='table' AND EXISTS(SELECT 1 FROM pragma_table_info(s.name) p WHERE p.name='trip')`) {
		if !slices.Contains(tables, str(r["name"])) {
			t.Errorf("missing from cleanup: %s", r["name"])
		}
	}
	q.Data = q.One("SELECT title FROM trips WHERE id=?", q.Trip)
	q.deleteTrip()
	if q.One("SELECT id FROM trips WHERE id=?", dest) == nil || q.One("SELECT id FROM trips WHERE id=?", q.Trip) != nil || len(q.Rows("PRAGMA foreign_key_check")) != 0 {
		t.Fatal("delete damaged the copy")
	}
}

func TestExactMoney(t *testing.T) {
	q := bookingTestRequest(t)
	v := q.parseAmount("99999999999999,9999", 4)
	total := new(big.Int).Mul(big.NewInt(v), big.NewInt(100))
	if got := amount(total, 4); got != "9999999999999999.9900" {
		t.Fatal(got)
	}
	for _, n := range []string{"0.01", "-1,1", "1e2", "3 000", "1.00001"} {
		bookingProblem(t, 400, func() { q.parseAmount(n, 0) })
	}
	if got := amount(big.NewInt(q.parseAmount("-0,015", 3)), 3); got != "-0.015" {
		t.Fatal(got)
	}
}

func TestBatchRetryAfterBusyDocumentWorker(t *testing.T) {
	if _, err := exec.LookPath("pdftotext"); err != nil {
		t.Skip(err)
	}
	q := bookingTestRequest(t)
	raw := resource("fixtures/billete-ferry.pdf")
	batch := q.createBatch([]any{M{"name": "ferry.pdf", "size": len(raw), "sha": digest(string(raw))}})
	q.Action = []string{"import-batches", str(batch["id"]), "0"}
	q.Data = M{"file": base64.StdEncoding.EncodeToString(raw)}
	q.Write = true
	func() {
		// Reserve both queue positions without launching a slow external process.
		for range cap(documentQueue) {
			documentQueue <- struct{}{}
			defer func() { <-documentQueue }()
		}
		bookingProblem(t, 503, func() { waitForDocument(t.Context(), 503) })
		file := q.importBatch()
		if file["state"] != "error" || !truth(file["retryable"]) || q.One("SELECT 1 FROM imports WHERE sha=?", digest(string(raw))) != nil {
			t.Fatal(file)
		}
	}()
	for range 2 {
		file := q.importBatch()
		if file["state"] != "ready" || truth(file["retryable"]) || num(file["entries"]) != 1 {
			t.Fatal(file)
		}
	}
	if num(q.One("SELECT COUNT(*) AS total FROM imports WHERE sha=?", digest(string(raw)))["total"]) != 1 {
		t.Fatal("repeat created a duplicate import")
	}
}

func TestViewerHasNoOfflineEditingControls(t *testing.T) {
	q := bookingTestRequest(t)
	q.Exec("UPDATE members SET role='viewer' WHERE id='sam' AND trip=?", q.Trip)
	bookingPerson(q, "sam")
	v := q.TripView()
	v["checklist"] = []M{{"id": key(), "kind": "task", "name": "Bring passport", "shared": true}}
	var buf bytes.Buffer
	q.writeAgenda(&buf, v, downloadOptions{ideas: "all", schedule: true}, "")
	markup, _, _ := strings.Cut(buf.String(), "<script")
	if !strings.Contains(markup, "Bring passport") || strings.Contains(markup, "data-new") || strings.Contains(markup, "save-checklist") {
		t.Fatal("viewer controls")
	}
}

func TestLocalizedInternalError(t *testing.T) {
	a, c, _ := localDomain(t)
	// A closed pool fails before dispatch but still passes the filesystem check.
	if err := a.DB.Close(); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/api/flight-history", nil)
	req.AddCookie(c)
	req.AddCookie(&http.Cookie{Name: "tp_lang", Value: "en"})
	w := httptest.NewRecorder()
	a.ServeHTTP(w, req)
	if w.Code != 500 || decode(w.Body.Bytes())["error"] != "The operation could not be completed." || strings.Contains(w.Body.String(), "sql:") {
		t.Fatal(w.Code, w.Body)
	}
}

func TestBoardingPassExcludedFromExports(t *testing.T) {
	if _, err := exec.LookPath("openssl"); err != nil {
		t.Skip(err)
	}
	a, alex, trip := localDomain(t)
	root := "/api/trips/" + trip
	post := func(c *http.Cookie, path string, data M) M {
		t.Helper()
		r := requestDomain(a, c, "POST", path, jsonText(data))
		if r.Code != 200 {
			t.Fatalf("%s: %d %s", path, r.Code, r.Body)
		}
		return decode(r.Body.Bytes())
	}
	second := requestDomain(a, nil, "POST", "/api/session", "{}").Result().Cookies()[0]
	invitation := post(alex, root+"/invite", M{"member": "sam"})
	post(second, "/api/join", M{"token": invitation["token"]})
	flight := post(alex, root+"/bookings", M{"kind": "flight", "flightNumber": "5J0572", "date": "2027-02-06", "depart": "23:40", "from": "CEB", "to": "MNL", "travelers": []string{"alex", "sam"}})
	wallet := root + "/bookings/" + str(flight["id"]) + "/wallet"
	post(second, wallet, M{"kind": "apple", "version": 0, "value": base64.StdEncoding.EncodeToString(resource("fixtures/disconnected.pkpass"))})
	boarding := requestDomain(a, second, "GET", wallet+"/boarding", "")
	if boarding.Code != 200 || obj(decode(boarding.Body.Bytes())["fields"])["departureGate"] != "F12" {
		t.Fatal("owner cannot open pass")
	}
	for _, file := range []string{"boarding", "apple.pkpass"} {
		if rec := requestDomain(a, alex, "GET", wallet+"/"+file, ""); rec.Code != 404 {
			t.Fatal("pass visible to another passenger", file)
		}
	}
	share := "/s/" + str(post(alex, root+"/share", M{})["share"])
	for _, url := range []string{share, share + "/calendar.ics", root, root + "/offline"} {
		rec := requestDomain(a, second, "GET", url, "")
		content := rec.Body.String()
		// The same compiled client is embedded for every traveler. Exclude its
		// exact bytes, while still inspecting all inline state and attributes.
		if url == root+"/offline" {
			content = strings.Replace(content, string(resource("web/offline.js")), "", 1)
		}
		if rec.Code != 200 || strings.Contains(content, "Delayed") || strings.Contains(content, `"F12"`) || strings.Contains(content, ">F12<") {
			t.Fatal("boarding information in", url)
		}
	}
	if _, err := a.DB.Exec(`UPDATE bookings SET data=json_set(data,'$.travelers',json('["alex"]')) WHERE trip=? AND id=?`, trip, flight["id"]); err != nil {
		t.Fatal(err)
	}
	if rec := requestDomain(a, second, "GET", wallet+"/boarding", ""); rec.Code != 404 {
		t.Fatal("former passenger still has access")
	}
}
