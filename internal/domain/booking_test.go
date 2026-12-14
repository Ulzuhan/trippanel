package domain

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func bookingTestRequest(t *testing.T) *Request {
	t.Helper()
	db, err := OpenDB(filepath.Join(t.TempDir(), "trip.sqlite3"))
	if err != nil {
		t.Fatal(err)
	}
	q := &Request{R: httptest.NewRequest("GET", "/api/trips/example", nil), App: &App{DB: db}, Session: "test-alex", Lang: "es"}
	q.Reopen()
	t.Cleanup(func() {
		if q.Tx != nil {
			_ = q.Tx.Rollback()
		}
		_ = db.Close()
	})
	for _, s := range []string{"alex", "sam", "rai", "luz", "noa"} {
		q.Exec("INSERT INTO sessions(id) VALUES(?)", "test-"+s)
	}
	q.SelectTrip(q.CreateTrip(nil, true))
	q.Exec("UPDATE members SET session='test-'||id WHERE trip=?", q.Trip)
	return q
}
func bookingPerson(q *Request, name string) {
	q.Session = "test-" + name
	q.SelectTrip(q.Trip)
}
func bookingProblem(t *testing.T, status int, fn func()) (p Problem) {
	t.Helper()
	defer func() {
		v := recover()
		var ok bool
		p, ok = v.(Problem)
		if !ok || p.Status != status {
			t.Fatalf("expected %d, got %#v", status, v)
		}
	}()
	fn()
	return
}
func bookingTestView(q *Request) M {
	view := M{"timezone": q.tripZone(), "owner": true, "demo": true}
	q.BookingView(view)
	return view
}
func TestBookingTimeTransitions(t *testing.T) {
	for _, day := range []string{"2027-03-28", "2027-10-31"} {
		if localInstant(day, "02:15", "Europe/Madrid") != nil {
			t.Fatal(day)
		}
	}
	if localInstant("2027-04-04", "01:45", "Australia/Lord_Howe") != nil {
		t.Fatal("half-hour fold was accepted")
	}
	if v := localInstant("2027-03-28", "03:15", "Europe/Madrid"); v == nil || v.Hour() != 1 {
		t.Fatal(v)
	}
	q := bookingTestRequest(t)
	fields := q.ticketTimes(M{"date": "2027-02-06", "depart": "00:20", "departureTimezone": "Asia/Manila", "bagDropCloses": "23:40", "bagDropDate": "2027-02-05", "arrive": "05:40", "arriveDate": "2027-02-06", "arrivalTimezone": "Asia/Tokyo"})
	if fields["bagDropDate"] != "2027-02-05" || fields["arrive"] != "04:40" {
		t.Fatal(fields)
	}
}
func TestBookingVisibilityAndRetries(t *testing.T) {
	q := bookingTestRequest(t)
	data := M{"requestId": "booking:1", "kind": "flight", "from": "Málaga", "to": "Osaka", "date": "2027-06-18", "depart": "22:30", "arrive": "09:10", "arriveDate": "2027-06-19", "flightNumber": "TP-123", "locator": "tp123", "commonLocator": "PRIVATE-11", "url": "https://mail.google.com/mail/u/0", "travelers": []any{"alex", "sam"}, "pdf": base64.StdEncoding.EncodeToString([]byte("%PDF-test")),
		"additionalLegs": []any{M{"kind": "train", "date": "2027-06-19", "depart": "10:15", "from": "Osaka", "to": "Nara", "seat": "PRIVATE-SEAT", "travelers": []any{"noa"}}}}
	id := q.NewBooking(data, "manual", nil)
	if retry := q.NewBooking(data, "manual", nil); retry != id {
		t.Fatal("lost receipt")
	}
	ids := q.LegIDs(id)
	if len(ids) != 2 {
		t.Fatal(ids)
	}
	bookingProblem(t, 409, func() { q.NewBooking(bookingMerged(data, M{"to": "Tokyo"}), "manual", nil) })
	d := bookingMerged(data, M{"requestId": "booking:2"})
	duplicate := bookingProblem(t, 409, func() { q.NewBooking(d, "manual", nil) })
	if jsonText(duplicate.Review["legPositions"]) != "[1,2]" {
		t.Fatal(duplicate)
	}
	bookingPerson(q, "sam")
	view := bookingTestView(q)
	if raw := jsonText(view); strings.Contains(raw, "mail.google.com") || strings.Contains(raw, "PRIVATE-SEAT") {
		t.Fatal("another traveller's fields visible")
	}
	bookingProblem(t, 404, func() { q.Document(ids[1]) })
	bookingPerson(q, "noa")
	if str(q.Document(ids[1])["content"]) != "%PDF-test" {
		t.Fatal("linked document missing")
	}
	bookingProblem(t, 404, func() { q.Document(id) })
	bookingProblem(t, 403, func() { q.NewBooking(data, "manual", nil) })
	q.Member = nil
	public := bookingTestView(q)
	raw := jsonText(public)
	for _, s := range []string{"private", "travelers", "mail.google.com", "TP-123", "PRIVATE-11", "PRIVATE-SEAT", "places"} {
		if strings.Contains(raw, s) {
			t.Fatalf("public leak %s", s)
		}
	}
}
func TestBookingRevisionAndDocuments(t *testing.T) {
	q := bookingTestRequest(t)
	upload := M{"booking": "flight-a", "requestId": "upload.1", "name": "título.pdf", "travelers": []any{"sam"}, "file": base64.StdEncoding.EncodeToString([]byte("%PDF-private"))}
	doc := q.PutDocument(upload)
	if q.PutDocument(upload)["id"] != doc["id"] {
		t.Fatal("retry created a second document")
	}
	bookingPerson(q, "sam")
	q.Document(str(doc["id"]))
	bookingPerson(q, "rai")
	bookingProblem(t, 404, func() { q.Document(str(doc["id"])) })
	bookingPerson(q, "alex")
	q.PutDocument(bookingMerged(upload, M{"requestId": "upload.2", "version": 1, "replace": doc["id"], "travelers": []any{}}))
	bookingPerson(q, "sam")
	bookingProblem(t, 404, func() { q.Document(str(doc["id"])) })
	bookingPerson(q, "alex")
	estimate := M{"arriving": "ferry-a", "departing": "flight-a", "minimum": 15, "maximum": 25, "version": 0, "source": "map"}
	q.saveEstimate(estimate)
	if num(q.saveEstimate(estimate)["version"]) != 1 {
		t.Fatal("estimate retry")
	}
	correction := M{"booking": "flight-a", "operation": "correct", "reason": "Hora nueva", "revision": 0, "from": "Osaka"}
	change := q.ProposeBookingChange(correction)
	q.Approve(str(change["id"]), "")
	if q.ProposeBookingChange(correction)["status"] != "applied" {
		t.Fatal("unexpected retry")
	}
	view := bookingTestView(q)
	if obj(arr(view["connections"])[0])["minimum"] != nil || obj(obj(obj(view["places"])["flight-a"])["from"])["lat"] != nil {
		t.Fatal("stale route")
	}
	cancel := q.ProposeBookingChange(M{"booking": "flight-a", "operation": "cancel", "reason": "Cancelado", "revision": 1})
	bookingProblem(t, 409, func() { q.Approve(str(cancel["id"]), "") })
	q.Approve(str(cancel["id"]), "flight-a")
	q.Approve(str(cancel["id"]), "flight-a")
	bookingProblem(t, 404, func() { q.Document(str(doc["id"])) })
	if v := bookingTestView(q); len(arr(v["cancelled"])) != 1 || len(arr(v["connections"])) != 0 {
		t.Fatal("cancelled booking still active")
	}
}
func TestBookingBilingualNoticesAndReplay(t *testing.T) {
	q := bookingTestRequest(t)
	var confirmations []M
	if err := json.Unmarshal(resource("fixtures/confirmaciones-es-en.json"), &confirmations); err != nil {
		t.Fatal(err)
	}
	for _, fixture := range confirmations {
		got := suggestDocument(str(fixture["text"]))
		for k, want := range obj(fixture["fields"]) {
			if got[k] != want {
				t.Errorf("%s: %s=%v, want %v", fixture["case"], k, got[k], want)
			}
		}
	}
	b := readBooking(q.bookingRow("flight-a")["data"])
	for language, m := range decode(resource("fixtures/reprogramaciones-es-en.json")) {
		fixture := obj(m)
		subject, body := str(fixture["subject"]), str(fixture["body"])
		kind, patch := q.ClassifyNotice(b, subject, body, false)
		if kind != "proposal" || patch["date"] != "2027-02-07" || patch["arriveDate"] != "2027-02-08" || patch["flightNumber"] != "Q7202" {
			t.Fatalf("%s: %s %v", language, kind, patch)
		}
		for k, want := range map[string]string{"offer": "offer", "uncertain": "conflict"} {
			got, _ := q.ClassifyNotice(b, subject, body+"\n"+str(fixture[k]), false)
			if got != want {
				t.Fatal(got, want)
			}
		}
	}
	for i, id := range []string{"m01", "m02", "m03", "m04"} {
		q.Replay(id)
		q.Replay(id)
		got := q.One("SELECT kind FROM changes WHERE trip=? AND id=?", q.Trip, id)
		if got["kind"] != []string{"duplicate", "offer", "proposal", "conflict"}[i] {
			t.Fatal(id, got)
		}
	}
	q.Approve("m03", "")
	if flight := readBooking(q.bookingRow("flight-a")["data"]); flight["flightNumber"] != "TPF202" || flight["depart"] != "13:00" {
		t.Fatal(flight)
	}
	if v := bookingTestView(q); num(obj(arr(v["connections"])[0])["gross"]) != 25 {
		t.Fatal(v["connections"])
	}
}
func TestBookingOfflineMerge(t *testing.T) {
	q := bookingTestRequest(t)
	patch := M{"format": "trippanel-schedule-v1", "trip": q.Trip, "member": "alex", "booking": "flight-a", "version": 0, "base": M{"bagDrop": "14:55"}, "edits": M{"bagDrop": "14:30"}, "reason": "Compañía"}
	q.Data = M{"patch": patch, "reviewVersion": 0}
	if changes := arr(q.reconcileSchedule(false)["changes"]); len(changes) != 1 || truth(obj(changes[0])["conflict"]) {
		t.Fatal(changes)
	}
	id := str(q.reconcileSchedule(true)["proposal"])
	q.Approve(id, "")
	if retry := q.reconcileSchedule(true); retry["status"] != "applied" || retry["proposal"] != id {
		t.Fatal(retry)
	}
	patch["edits"] = M{"bagDrop": []any{"2027-02-05", "23:55"}}
	if !truth(obj(arr(q.reconcileSchedule(false)["changes"])[0])["conflict"]) {
		t.Fatal("missed conflict")
	}
	bookingProblem(t, 409, func() { q.reconcileSchedule(true) })
	q.Data["reviewVersion"] = 1
	bookingProblem(t, 400, func() { q.reconcileSchedule(true) })
	q.Data["choices"] = M{"bagDrop": "file"}
	q.Approve(str(q.reconcileSchedule(true)["proposal"]), "")
	if b := readBooking(q.bookingRow("flight-a")["data"]); b["bagDropDate"] != "2027-02-05" || b["bagDropCloses"] != "23:55" {
		t.Fatal(b)
	}
}
func TestBookingCalendarAndBatch(t *testing.T) {
	q := bookingTestRequest(t)
	input := "BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:1\nDTSTART;TZID=Europe/Madrid:20270327T120000\nDURATION:P1D\nSUMMARY:Hotel\nEND:VEVENT\nBEGIN:VEVENT\nUID:2\nDTSTART;TZID=Europe/Madrid:20270327T120000\nDURATION:PT24H\nSUMMARY:Hotel\nEND:VEVENT\nEND:VCALENDAR"
	entries := q.reviewFile(M{"format": "ics", "text": input})
	for i, e := range entries {
		fields := obj(q.pasteView(q.pastedDraft(str(e["id"])))["fields"])
		if fields["arrive"] != []string{"18:00", "19:00"}[i] {
			t.Fatal(fields)
		}
	}
	csv := "id,tipo,fecha,origen,destino,salida\nA,ferry,2027-02-07,Bohol,Leyte,10:35\nbad,ferry"
	f := M{"name": "import.csv", "size": len(csv), "sha": digest(csv)}
	other := M{"name": "other.csv", "size": 1, "sha": digest("x")}
	batch := q.createBatch([]any{f, other})
	if batch["id"] != q.createBatch([]any{other, f})["id"] {
		t.Fatal("duplicate batch")
	}
	q.Action = []string{"import-batches", str(batch["id"]), "0"}
	q.Write = true
	q.Data = M{"file": base64.StdEncoding.EncodeToString([]byte(csv))}
	if meta := q.importBatch(); meta["state"] != "ready" || num(meta["issues"]) != 1 {
		t.Fatal(meta)
	}
	q.Write = false
	receipt := obj(arr(q.importBatch()["items"])[0])
	if receipt["state"] != "pending" {
		t.Fatal(receipt)
	}
	bookingPerson(q, "luz")
	bookingProblem(t, 404, func() { q.importBatch() })
	bookingPerson(q, "alex")
	draft := q.pastedDraft(str(receipt["id"]))
	q.Data = obj(q.pasteView(draft)["fields"])
	q.Data["travelers"] = []any{"alex"}
	q.confirmPaste(draft)
	if row := obj(arr(q.importBatch()["items"])[0]); row["state"] != "saved" {
		t.Fatal(row)
	}
}
func TestBookingOSRM(t *testing.T) {
	q := bookingTestRequest(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.Contains(r.URL.Path, "123.910000,10.290000;123.980000,10.310000") {
			t.Errorf("wrong stops: %s", r.URL.Path)
		}
		if strings.HasPrefix(r.URL.Path, "/table/") {
			_, _ = w.Write([]byte(`{"code":"Ok","durations":[[0,330],[320,0]]}`))
		} else {
			_, _ = w.Write([]byte(`{"code":"Ok","routes":[{"duration":330,"distance":1823}]}`))
		}
	}))
	defer srv.Close()
	t.Setenv("TRIPPANEL_OSRM_URL", srv.URL)
	t.Setenv("TRIPPANEL_OSRM_DATASET", "Test")
	q.Action = []string{"connections", "ferry-a", "flight-a", "driving"}
	if result := obj(q.BookingRoute()); num(result["minutes"]) != 6 {
		t.Fatal(result)
	}
	q.Action = []string{"day-route", "driving"}
	q.Write = true
	q.Data = M{"day": "2027-02-06", "stops": []any{M{"key": "ferry-a/to", "revision": 0, "lat": 10.29, "lon": 123.91}, M{"key": "flight-a/from", "revision": 0, "lat": 10.31, "lon": 123.98}}}
	if r := obj(q.BookingRoute()); len(arr(r["seconds"])) != 2 {
		t.Fatal(r)
	}
	obj(arr(q.Data["stops"])[0])["revision"] = 4
	bookingProblem(t, 409, func() { q.BookingRoute() })
	bookingPerson(q, "noa")
	bookingProblem(t, 403, func() { q.BookingRoute() })
	t.Setenv("TRIPPANEL_OSRM_URL", "https://example.com")
	if routingAvailable() {
		t.Fatal("public OSRM configured")
	}
}
func TestBookingFlightHistoryScope(t *testing.T) {
	q := bookingTestRequest(t)
	q.SelectTrip(q.CreateTrip(M{"title": "Japón", "timezone": "Asia/Tokyo", "date": "2019-02-01", "name": "Alex"}, false))
	id := q.NewBooking(M{"kind": "flight", "from": "Osaka", "to": "Tokyo", "date": "2019-02-01", "depart": "06:30", "flightNumber": "TP200", "locator": "TP-200", "travelers": []any{q.Member["id"]}}, "manual", nil)
	d := M{"state": "flown", "version": 0, "revision": 0}
	q.recordOutcome(id, d)
	q.recordOutcome(id, d)
	bookingProblem(t, 409, func() { q.recordOutcome(id, bookingMerged(d, M{"state": "missed"})) })
	q.R = httptest.NewRequest("GET", "/api/flight-history?year=2019&state=flown&page=2", nil)
	history := obj(q.History())
	if history["matched"] != 1 || history["page"] != 1 || obj(arr(history["rows"])[0])["number"] != "" {
		t.Fatal(history)
	}
	q.Session = "test-sam"
	if obj(q.History())["matched"] != 0 {
		t.Fatal("another profile's history")
	}
}
func TestBookingWallet(t *testing.T) {
	if _, err := exec.LookPath("openssl"); err != nil {
		t.Skip("openssl not installed")
	}
	raw := resource("fixtures/disconnected.pkpass")
	if !bytes.Equal(applePass(t.Context(), base64.StdEncoding.EncodeToString(raw)), raw) {
		t.Fatal("wrong pass")
	}
	info := walletJSON(walletFile(walletEntries(raw)["pass.json"]))
	details := boardingDetails(info, M{"flightNumber": "5J0572", "date": "2027-02-06", "from": "CEB", "to": "MNL"}, "Asia/Manila")
	if details["match"] != "numberAndDate" || num(details["departureChangeMinutes"]) != 45 || strings.Contains(jsonText(details), "PRIVADO") {
		t.Fatal(details)
	}
	if walletJSON([]byte(`{"name":"a","nested":{"a":1,"a":2}}`)) != nil {
		t.Fatal("duplicate key accepted")
	}
	tampered := slices.Clone(raw)
	tampered[len(raw)/2] ^= 1
	bookingProblem(t, 400, func() { applePass(t.Context(), base64.StdEncoding.EncodeToString(tampered)) })
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	_, _ = z.Create("../pass.json")
	_ = z.Close()
	if walletEntries(buf.Bytes()) != nil {
		t.Fatal("invalid archive accepted")
	}
}
