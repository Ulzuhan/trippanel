package domain

import (
	"encoding/base64"
	"strings"
	"sync"
	"testing"
	"time"
)

const flightNotice = "From: reservas@ejemplo.test\r\nSubject: Reprogramación confirmada\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nLocalizador: FICT-A7\r\nFecha: 2027-02-06\r\nVuelo anterior: TPF204\r\nSalida anterior: 15:40\r\nNueva salida: 13:00\r\nNuevo vuelo: TPF202\r\nCierre de equipaje: 12:15"

func TestInboxTransportCopies(t *testing.T) {
	lab := assistantLab(t)
	path := "/api/trips/" + str(lab.call(t, "/api/demo", M{}, 200)["id"])
	// The same email from a desktop app, a phone and a client retrying in parallel.
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		raw := flightNotice
		if i%2 != 0 {
			raw = strings.ReplaceAll(raw, "\r\n", "\n")
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			item, out := lab.request(path+"/mail/import", M{"file": base64.StdEncoding.EncodeToString([]byte(raw))}, "")
			if out.Code != 200 || item["state"] != "proposal" {
				t.Errorf("delivery got %d / %v", out.Code, item["state"])
			}
		}()
	}
	wg.Wait()
	inbox := arr(lab.call(t, path+"/mail", nil, 200)["receipts"])
	trip := lab.call(t, path, nil, 200)
	if len(inbox) != 1 || len(arr(trip["changes"])) != 1 || len(arr(trip["notices"])) != 0 {
		t.Fatalf("receipts %d proposals %d notices %d", len(inbox), len(arr(trip["changes"])), len(arr(trip["notices"])))
	}
	if num(obj(inbox[0])["repeats"]) != 1 || obj(inbox[0])["body"] != nil || obj(inbox[0])["sender"] != nil {
		t.Fatal("inbox must report repeats without loading evidence")
	}
}

func TestInboxIndependentSources(t *testing.T) {
	q := bookingTestRequest(t)
	first := q.receiveMail([]byte(flightNotice), "", nil)
	id := str(first["change_id"])
	bookingPerson(q, "sam")
	other := strings.Replace(flightNotice, "reservas@", "equipo@", 1) + "\r\nPasajeros: 2"
	second := q.receiveMail([]byte(other), "", nil)
	if first["id"] == second["id"] || second["change_id"] != id || len(q.Rows("SELECT 1 FROM changes")) != 1 {
		t.Fatal("two private sources for the same proposal must have separate receipts and one review")
	}
	bookingProblem(t, 404, func() { q.receipt(str(first["id"])) })
	third := q.receiveMail([]byte(strings.Replace(other, "13:00", "13:15", 1)), "", nil)
	if third["change_id"] == id || len(q.Rows("SELECT 1 FROM changes")) != 2 {
		t.Fatal("merged a different time")
	}
	q.Approve(id, "")
	q.Approve(id, "")
	if len(q.Rows("SELECT 1 FROM notices")) != 3 || len(q.Rows("SELECT 1 FROM booking_records WHERE revision=1")) != 1 {
		t.Fatal("duplicate delivery or booking")
	}
	if r := q.receiveMail([]byte(other), "", nil); r["state"] != "applied" || r["id"] != second["id"] {
		t.Fatal("resolved source was reopened")
	}
	bookingPerson(q, "alex")
	bookingProblem(t, 404, func() { q.receipt(str(second["id"])) })
	if !strings.Contains(str(first["body"]), "15:40") {
		t.Fatal("missing original evidence")
	}
}

func TestNoticeFollowsOnlyLatestConfirmedRevision(t *testing.T) {
	q := bookingTestRequest(t)
	q.App.Auth = &Auth{Binding: "local"}
	q.App.Mail = &MailConfig{push: &pushConfig{}}
	q.Exec("INSERT INTO email_subscriptions VALUES('s',?,?,?,?,'test@example.invalid',1,'proof',unixepoch()+60,10,1,'[]')", q.Trip, "alex", "local", q.Session)
	q.Exec("INSERT INTO push_subscriptions VALUES('p',?,?,?,'dev','local',NULL,'https://example.invalid',X'01',X'02','',10,1,'[]')", q.Trip, "alex", q.Session)
	r := q.receiveMail([]byte(flightNotice), "", nil)
	stamp := time.Now().Unix()
	for _, push := range []bool{false, true} {
		if row, text := q.nextNotice(push, nil, stamp); row != nil || text != "" {
			t.Fatal("announced a pending proposal")
		}
	}
	id := str(r["change_id"])
	q.Approve(id, "")
	prior := map[bool]M{}
	for _, push := range []bool{false, true} {
		row, text := q.nextNotice(push, nil, stamp)
		if row["ref"] != id || text == "" || strings.Contains(text, "FICT-A7") {
			t.Fatal("missing or private confirmed notice")
		}
		prior[push] = row
	}
	// Revoke the decision while the transport is being prepared.
	q.revisitSchedule(id, "undo", M{"version": 1})
	for _, push := range []bool{false, true} {
		if _, text := q.nextNotice(push, prior[push], stamp); text != "" {
			t.Error("obsolete confirmation survived undo")
		}
		current, text := q.nextNotice(push, nil, stamp)
		if !strings.HasPrefix(str(current["ref"]), "undo-") || text == "" {
			t.Error("the restoration should replace the old notification")
		}
	}
}

func TestInboxPrivacyStatusAndConflict(t *testing.T) {
	q := bookingTestRequest(t)
	first := "Message-ID: <source@example.test>\r\n" + flightNotice
	r := q.receiveMail([]byte(first), "", nil)
	id := str(r["change_id"])
	// A second private source can include a different party size. It remains
	// accessible but cannot change a pending proposal's provenance or trust.
	copy := strings.Replace(flightNotice, "reservas@", "other@", 1) + "\r\nGuests: 3"
	s := q.receiveDelivery([]byte(copy), "other@ejemplo.test", nil, "forward")
	if s["id"] == r["id"] || s["change_id"] != id || num(s["related"]) != 1 || s["state"] != "proposal" || !truth(s["verified"]) {
		t.Fatal("a second source should only share the decision")
	}
	if x := q.receiptView(q.receipt(str(r["id"]))); truth(x["verified"]) || num(x["related"]) != 1 {
		t.Fatal("an additional source must not promote an unverified original")
	}
	mismatch := q.receiveMail([]byte(strings.Replace(first, "13:00", "13:05", 1)), "", nil)
	if mismatch["change_id"] == id || mismatch["state"] != "conflict" {
		t.Fatal("a changed message reusing its identifier must be reviewed")
	}
	bookingPerson(q, "sam")
	other := q.receiveMail([]byte(copy), "", nil)
	if other["change_id"] != id || num(other["related"]) != 0 || len(q.mailHeaders()) != 1 || num(q.mailHeaders()[0]["related"]) != 0 {
		t.Fatal("revealed another member's inbox")
	}
	bookingPerson(q, "alex")
	q.Approve(id, "")
	for _, row := range q.mailHeaders() {
		if row["id"] == mismatch["id"] {
			if !truth(row["historical"]) {
				t.Fatal("old conflict is still pending")
			}
		} else if row["state"] != "applied" || num(row["related"]) != 1 || truth(row["historical"]) {
			t.Fatal("source state diverged after approval")
		}
	}
	q.revisitSchedule(id, "undo", M{"version": 1})
	if !truth(q.receiptView(q.receipt(str(r["id"])))["historical"]) {
		t.Fatal("old approval shown as current after undo")
	}
}

func TestRepeatAfterDiscardPreservesErasure(t *testing.T) {
	lab := assistantLab(t)
	path := "/api/trips/" + str(lab.call(t, "/api/demo", M{}, 200)["id"]) + "/mail"
	payload := M{"file": base64.StdEncoding.EncodeToString([]byte("From: guest@example.test\r\nSubject: Pickup\r\n\r\nTravellers: 3"))}
	id := str(lab.call(t, path+"/import", payload, 200)["id"])
	lab.call(t, path+"/import", payload, 200)
	lab.call(t, path+"/"+id+"/discard", M{}, 200)
	again := lab.call(t, path+"/import", payload, 200)
	if again["id"] != id || again["state"] != "discarded" || !truth(again["repeated"]) || again["lastReceived"] != nil || num(again["repeats"]) != 0 {
		t.Fatal("reintroduced a discarded receipt")
	}
	for _, key := range []string{"subject", "body", "sender", "origin", "lastOrigin"} {
		if truth(again[key]) {
			t.Fatal("discarded content restored", key)
		}
	}
}

func TestInboxFingerprintIncludesEvidenceBeyondPreview(t *testing.T) {
	q := bookingTestRequest(t)
	raw := "From: other@example.test\r\nSubject: Confirmación\r\n\r\n" + strings.Repeat("a", maxMailText)
	x := q.receiveMail([]byte(raw+"b"), "", nil)
	y := q.receiveMail([]byte(raw+"c"), "", nil)
	if x["id"] == y["id"] || x["state"] != "ambiguous" || y["state"] != "ambiguous" || len(q.mailHeaders()) != 2 {
		t.Fatal("distinct long messages must not merge or apply")
	}
}
