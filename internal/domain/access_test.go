package domain

import (
	"encoding/base64"
	"strings"
	"testing"
)

func TestIndividualTripAccess(t *testing.T) {
	q := bookingTestRequest(t)
	q.App.Auth = &Auth{Binding: "local"}
	trip := q.Trip
	member := func(id string) M {
		for _, m := range q.tripMembers(true) {
			if m["id"] == id {
				return m
			}
		}
		t.Fatal("missing person")
		return nil
	}
	access := func(id, action string) M {
		return M{"member": id, "action": action, "version": member(id)["accessVersion"]}
	}
	initial := jsonText(q.Rows("SELECT * FROM booking_records WHERE trip=? ORDER BY id", trip))
	if strings.Contains(jsonText(q.tripMembers(true)), "test-") || strings.Contains(jsonText(q.tripMembers(false)), "accessVersion") {
		t.Fatal("exposed account data")
	}
	q.Data = access("alex", "withdraw")
	bookingProblem(t, 409, func() { q.changeAccess() })
	q.Data = access("noa", "withdraw")
	bookingPerson(q, "sam")
	bookingProblem(t, 403, func() { q.changeAccess() })
	bookingPerson(q, "noa")
	other := q.CreateTrip(nil, true)
	local := q.issueLocal(trip, "test", []string{"read"})["id"]
	second := q.issueLocal(other, "test", []string{"read"})["id"]
	global := q.issueLocal(nil, "test", []string{"read"})["id"]
	q.Exec("INSERT INTO mail_aliases VALUES(?,?,?)", trip, "noa", "test@example.invalid")
	q.Exec("INSERT INTO login_attempts VALUES('state','test','test','test','test','test',unixepoch()+90,0)")
	q.Exec("INSERT INTO assistant_authorizations VALUES('state',?,?,?,?)", q.Session, trip, "test", "[]")
	q.Exec("INSERT INTO email_subscriptions VALUES('s',?,?,?,?,'test@example.invalid',1,'proof',unixepoch()+60,10,1,'[]')", trip, "noa", "local", q.Session)
	q.Exec("INSERT INTO push_subscriptions VALUES('p',?,?,?,'dev','local',NULL,'https://example.invalid',X'01',X'02','test',10,1,'[]')", trip, "noa", q.Session)
	q.Exec("INSERT INTO push_outbox(subscription,kind,ref,booking,deadline) VALUES('p','change','ref','flight-a',unixepoch()+60)")
	bookingPerson(q, "alex")
	saved := q.Data
	q.changeAccess()
	if !truth(member("noa")["withdrawn"]) || truth(member("noa")["joined"]) {
		t.Fatal("access still active")
	}
	bookingProblem(t, 409, func() { q.changeAccess() })
	for _, table := range strings.Fields("mail_aliases login_attempts assistant_authorizations email_subscriptions push_subscriptions push_outbox") {
		if q.One("SELECT 1 FROM "+table) != nil {
			t.Fatal("connection not closed", table)
		}
	}
	if q.One("SELECT 1 FROM assistant_credentials WHERE id=?", local) != nil || len(q.Rows("SELECT 1 FROM assistant_credentials WHERE id IN (?,?)", global, second)) != 2 {
		t.Fatal("credential scope")
	}
	q.Session = "test-noa"
	bookingProblem(t, 404, func() { q.SelectTrip(trip) })
	if len(q.Trips()) != 1 || q.Trips()[0]["id"] != other {
		t.Fatal("withdrawal affected the wrong trips")
	}
	q.SelectTrip(other)
	q.Session = "test-alex"
	q.SelectTrip(trip)
	q.Data = M{"member": "noa"}
	bookingProblem(t, 409, func() { q.Invite() })
	// A rolled-back binary must not be able to hand the old member's data to a different account.
	q.Exec("UPDATE members SET invite='bad' WHERE trip=? AND id='noa' AND session IS NULL", trip)
	if truth(member("noa")["invited"]) {
		t.Fatal("withdrawn slot offered for reuse")
	}
	q.Data = access("noa", "restore")
	q.changeAccess()
	q.Data = saved
	bookingProblem(t, 409, func() { q.changeAccess() })
	bookingPerson(q, "noa")
	if q.Member["id"] != "noa" || q.One("SELECT 1 FROM assistant_credentials WHERE id=?", local) != nil || initial != jsonText(q.Rows("SELECT * FROM booking_records WHERE trip=? ORDER BY id", trip)) {
		t.Fatal("history or permissions changed")
	}
	if len(q.Rows("PRAGMA foreign_key_check")) != 0 {
		t.Fatal("broken references")
	}
}

func TestPendingTripAccess(t *testing.T) {
	q := bookingTestRequest(t)
	q.Data = M{"name": "Lin", "role": "viewer"}
	first := str(q.Invite()["token"])
	id := q.One("SELECT id FROM members WHERE invite=?", digest(first))["id"]
	q.Data = M{"member": id, "version": 0}
	second := str(q.Invite()["token"])
	if q.One("SELECT 1 FROM members WHERE invite=?", digest(first)) != nil {
		t.Fatal("previous invitation survived rotation")
	}
	q.Data = M{"member": id, "version": 0, "action": "cancel"}
	bookingProblem(t, 409, func() { q.changeAccess() })
	if q.One("SELECT 1 FROM members WHERE invite=?", digest(second)) == nil {
		t.Fatal("new link cancelled by stale view")
	}
	q.Data["version"] = 1
	q.changeAccess()
	if q.One("SELECT 1 FROM members WHERE invite=?", digest(second)) != nil {
		t.Fatal("cancelled invitation remains valid")
	}
	q.Data["version"] = 2
	next := str(q.Invite()["token"])
	q.Exec("INSERT INTO sessions VALUES('fresh')")
	q.Exec("UPDATE members SET session='fresh', invite=NULL WHERE invite=?", digest(next))
	q.Data["version"] = 3
	bookingProblem(t, 409, func() { q.changeAccess() })
	if q.One("SELECT 1 FROM members WHERE trip=? AND id=? AND session='fresh'", q.Trip, id) == nil {
		t.Fatal("late cancellation removed the member")
	}
}

func TestDocumentAudience(t *testing.T) {
	q := bookingTestRequest(t)
	raw := []byte("%PDF-private")
	upload := M{"booking": "flight-a", "requestId": "access.1", "name": "private.pdf", "travelers": []any{"sam"}, "file": base64.StdEncoding.EncodeToString(raw)}
	id := str(q.PutDocument(upload)["id"])
	grant := M{"booking": "flight-a", "replace": id, "version": 1, "requestId": "access.2", "travelers": []any{}}
	save := func(d M) M { return q.saveDocument(d, true) }
	bookingProblem(t, 400, func() { save(bookingMerged(grant, M{"file": "ignored"})) })
	bookingProblem(t, 400, func() { save(bookingMerged(grant, M{"travelers": []any{"unknown"}})) })
	bookingPerson(q, "sam")
	q.Document(id)
	bookingProblem(t, 404, func() { save(grant) })
	bookingPerson(q, "noa")
	bookingProblem(t, 403, func() { save(grant) })
	bookingPerson(q, "alex")
	q.Exec("UPDATE booking_records SET revision=1 WHERE trip=? AND id='flight-a'", q.Trip)
	if num(save(grant)["version"]) != 2 || num(save(grant)["version"]) != 2 {
		t.Fatal("replayed access")
	}
	bookingProblem(t, 409, func() { save(bookingMerged(grant, M{"requestId": "access.3"})) })
	bookingProblem(t, 409, func() { save(bookingMerged(grant, M{"travelers": []any{"sam"}})) })
	if str(q.Document(id)["content"]) != string(raw) || q.One("SELECT 1 FROM booking_documents WHERE id=? AND revision=0", id) == nil {
		t.Fatal("a permission edit changed ticket contents or freshness")
	}
	bookingPerson(q, "sam")
	bookingProblem(t, 404, func() { q.Document(id) })
	if strings.Contains(jsonText(bookingTestView(q)), "private.pdf") {
		t.Fatal("file metadata still visible")
	}
	bookingPerson(q, "alex")
	save(bookingMerged(grant, M{"version": 2, "requestId": "access.4", "travelers": []any{"sam"}}))
	bookingPerson(q, "sam")
	q.Document(id)
}

func TestOriginalTicketAudience(t *testing.T) {
	q := bookingTestRequest(t)
	fields := M{"requestId": "new-ferry", "kind": "ferry", "from": "Manila", "to": "Coron", "date": "2027-02-12", "depart": "10:30", "travelers": []any{"alex", "sam"}, "pdf": base64.StdEncoding.EncodeToString([]byte("%PDF-first"))}
	id := q.NewBooking(fields, "manual", nil)
	bookingPerson(q, "sam")
	q.Document(id)
	bookingPerson(q, "alex")
	grant := M{"booking": id, "replace": id, "version": 1, "requestId": "only-alex", "travelers": []any{}}
	stable := bookingMerged(grant, M{"requestId": "same-ferry", "travelers": []any{"sam", "alex"}})
	if q.saveDocument(stable, true)["id"] != id || q.saveDocument(stable, true)["id"] != id || q.documentVersion() != 0 {
		t.Fatal("an unchanged audience moved the ticket")
	}
	q.Document(id)
	doc := str(q.saveDocument(grant, true)["id"])
	if !strings.HasPrefix(doc, "doc.") || q.saveDocument(grant, true)["id"] != doc || str(q.Document(doc)["content"]) != "%PDF-first" {
		t.Fatal("original bytes or retry")
	}
	bookingPerson(q, "sam")
	bookingProblem(t, 404, func() { q.Document(id) })
	bookingProblem(t, 404, func() { q.Document(doc) })
	if len(q.Rows("PRAGMA foreign_key_check")) != 0 {
		t.Fatal("broken references")
	}
}

func TestTripAndAccountAssistantsAfterWithdrawal(t *testing.T) {
	q := bookingTestRequest(t)
	q.App.Auth = &Auth{Binding: "local"}
	trip := q.Trip
	bookingPerson(q, "noa")
	personal := q.CreateTrip(nil, true)
	token := func(id any) string {
		return str(q.issueLocal(id, "Read", []string{"read"})["token"])
	}
	one, all, other := token(trip), token(nil), token(personal)
	fetch := func(token, target, action string) M {
		t.Helper()
		client := *q
		client.Member = nil
		client.R = q.R.Clone(q.R.Context())
		client.R.Header.Set("Authorization", "Bearer "+token)
		grant := client.authenticateAssistant()
		answer := obj(client.rpc(grant, M{"jsonrpc": "2.0", "method": "tools/call", "id": "test",
			"params": M{"name": action, "arguments": M{"trip": target}}}))
		if answer["error"] != nil {
			t.Fatal("invalid RPC", answer["error"])
		}
		return obj(answer["result"])
	}
	checkAccess := func(token, target string, permitted bool) {
		t.Helper()
		got := fetch(token, target, "get_itinerary")
		if truth(got["isError"]) == permitted || permitted && (obj(got["structuredContent"])["id"] != target || strings.Contains(jsonText(got), "\"private\"")) {
			t.Fatal("unexpected assistant access")
		}
	}
	checkAccess(one, trip, true)
	checkAccess(one, personal, false)
	checkAccess(all, trip, true)
	checkAccess(all, personal, true)
	if !truth(fetch(one, trip, "add_booking")["isError"]) {
		t.Fatal("reader could write")
	}
	bookingPerson(q, "alex")
	for i, action := range []string{"withdraw", "restore"} {
		q.Data = M{"member": "noa", "action": action, "version": i + 1}
		q.changeAccess()
		bookingProblem(t, 401, func() { fetch(one, trip, "get_itinerary") })
		checkAccess(all, trip, action == "restore")
		checkAccess(all, personal, true)
		checkAccess(other, personal, true)
		checkAccess(other, trip, false)
	}
}
