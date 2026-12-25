package domain

import (
	"encoding/base64"
	"strings"
	"testing"
)

func workspaceRow(t *testing.T, q *Request, group, id string) M {
	t.Helper()
	for _, item := range arr(obj(q.TripRoute())[group]) {
		if row := obj(item); row["id"] == id {
			return row
		}
	}
	t.Fatalf("missing %s/%s", group, id)
	return nil
}

func TestWorkspaceBookedByIsPrivate(t *testing.T) {
	q := bookingTestRequest(t)
	save := func(member string, version int) M {
		return q.saveBooker("ferry-a", M{"member": member, "version": version})
	}
	original := jsonText(q.bookingRow("ferry-a"))
	bookingProblem(t, 400, func() { save("external", 0) })
	bookingProblem(t, 404, func() { q.saveBooker("flight-b", M{"member": "luz", "version": 0}) })
	if save("noa", 0)["version"] != 1 || num(save("noa", 0)["version"]) != 1 {
		t.Fatal("retry changed the version")
	}
	bookingProblem(t, 409, func() { save("alex", 0) })
	booking := workspaceRow(t, q, "bookings", "ferry-a")
	if obj(booking["booker"])["member"] != "noa" || booking["contributor"] != "sam" || jsonText(q.bookingRow("ferry-a")) != original {
		t.Fatal("booker overwrote contributor or the booking")
	}
	if strings.Contains(jsonText(q.TripView()), `"booker"`) {
		t.Fatal("annotation leaked beyond the interactive workspace")
	}
	for _, who := range []string{"sam", "rai", "noa", "luz"} {
		bookingPerson(q, who)
		if strings.Contains(jsonText(q.TripRoute()), `"booker"`) {
			t.Fatalf("booker visible to %s", who)
		}
		bookingProblem(t, 403, func() { save("sam", 1) })
	}
	bookingPerson(q, "alex")
	save("", 1)
	bookingProblem(t, 409, func() { save("alex", 0) })
	if v := obj(workspaceRow(t, q, "bookings", "ferry-a")["booker"]); v["member"] != "" || num(v["version"]) != 2 {
		t.Fatal(v)
	}
}

func TestWorkspaceMidnightAndUnknown(t *testing.T) {
	q := bookingTestRequest(t)
	for _, kind := range []string{"activity", "restaurant"} {
		d := M{"date": "2027-02-06", "kind": kind, "location": "Market", "travelers": []string{"alex"}}
		bookingProblem(t, 400, func() { q.NewBooking(bookingMerged(d, M{"arrive": "01:00"}), "manual", nil) })
		id := q.NewBooking(d, "manual", nil)
		instant := func() M { return obj(obj(q.TripView()["bookingInstants"])[id]) }
		if bookingHas(instant(), "depart") {
			t.Fatal("unknown time got a fake clock")
		}
		apply := func(clock string) {
			proposal := q.ProposeTime(M{"booking": id, "reason": "Test", "time": clock})
			q.Approve(proposal, "")
		}
		apply("00:00")
		if instant()["depart"] != localInstant("2027-02-06", "00:00", "Asia/Manila").Unix() {
			t.Fatal(instant())
		}
		apply("")
		if bookingHas(instant(), "depart") {
			t.Fatal("time was not cleared")
		}
	}
	bookingProblem(t, 400, func() { q.ProposeTime(M{"booking": "flight-a", "time": "", "reason": "Test"}) })
}

func TestWorkspaceRevisit(t *testing.T) {
	q := bookingTestRequest(t)
	for _, id := range []string{"m01", "m02", "m03"} {
		q.Replay(id)
	}
	for _, who := range []string{"rai", "noa", "luz", "alex"} {
		bookingPerson(q, who)
		want := 403
		if who == "alex" {
			want = 409
		}
		bookingProblem(t, want, func() { q.revisitSchedule("m03", "reopen", M{"version": 0}) })
	}
	q.declineBookingChange("m03")
	if workspaceRow(t, q, "changes", "m03")["revisit"] != "reopen" {
		t.Fatal("cannot reopen a declined change")
	}
	reopen := func(id string, version int) string {
		return str(q.revisitSchedule(id, "reopen", M{"version": version})["id"])
	}
	reopened := reopen("m03", 0)
	if reopened != reopen("m03", 0) || workspaceRow(t, q, "changes", "m03")["revisit"] != nil {
		t.Fatal("duplicate")
	}
	upload := func(request string) string {
		return str(q.PutDocument(M{"booking": "flight-a", "requestId": request, "name": request + ".pdf", "travelers": []any{}, "file": base64.StdEncoding.EncodeToString([]byte("%PDF-" + request))})["id"])
	}
	old := upload("before")
	q.Approve(reopened, "")
	if workspaceRow(t, q, "bookings", "flight-a")["ticketChanged"] != true || workspaceRow(t, q, "changes", reopened)["revisit"] != "undo" {
		t.Fatal("ticket must be marked previous")
	}
	added := upload("between")
	undo := func(rev int) string { return str(q.revisitSchedule(reopened, "undo", M{"version": rev})["id"]) }
	bookingProblem(t, 409, func() { undo(0) })
	bookingPerson(q, "rai")
	bookingProblem(t, 403, func() { undo(1) })
	bookingPerson(q, "alex")
	pending := undo(1)
	if pending != undo(1) || workspaceRow(t, q, "changes", pending)["status"] != "pending" {
		t.Fatal("lost proposal")
	}
	b := workspaceRow(t, q, "bookings", "flight-a")
	if b["depart"] != "15:40" || b["bagDropCloses"] != "14:55" || b["flightNumber"] != "TPF204" || num(b["revision"]) != 2 || b["ticketChanged"] != false {
		t.Fatalf("schedule not restored: %v", b)
	}
	status := map[string]bool{}
	for _, doc := range availableTickets(b) {
		status[str(doc["id"])] = truth(doc["previous"])
	}
	if len(status) != 3 || !status[added] || status[old] || status["flight-a"] {
		t.Fatal(status)
	}
	if num(workspaceRow(t, q, "bookings", "flight-b")["revision"]) != 0 {
		t.Fatal("changed independent booking")
	}
	if q.One("SELECT count(*) AS n FROM changes WHERE trip=? AND status='applied'", q.Trip)["n"] != int64(2) {
		t.Fatal("history lost")
	}
	q.Approve(pending, "")
	if workspaceRow(t, q, "bookings", "flight-a")["depart"] != "13:00" {
		t.Fatal("proposal did not survive")
	}
	edit := q.ProposeTime(M{"booking": "flight-a", "time": "17:00", "reason": "Test", "bagDropCloses": "16:15"})
	bookingProblem(t, 409, func() { q.revisitSchedule(pending, "undo", M{"version": 3}) })
	q.Approve(edit, "")
	bookingProblem(t, 409, func() { q.revisitSchedule(pending, "undo", M{"version": 3}) })
	if workspaceRow(t, q, "bookings", "flight-a")["depart"] != "17:00" {
		t.Fatal("overwrote a newer booking")
	}
}
func TestWorkspaceTimeReviewBoundary(t *testing.T) {
	q := bookingTestRequest(t)
	id := q.NewBooking(M{"date": "2027-02-07", "kind": "restaurant", "location": "Dinner", "travelers": []string{"alex", "rai", "noa"}}, "manual", nil)
	change := func(version int, clock string, confirm bool) M {
		return q.updateTime(id, M{"version": version, "time": clock, "confirm": confirm})
	}
	bookingPerson(q, "sam")
	bookingProblem(t, 404, func() { change(0, "19:30", true) })
	bookingPerson(q, "noa")
	bookingProblem(t, 403, func() { change(0, "19:30", false) })
	bookingPerson(q, "rai")
	bookingProblem(t, 403, func() { change(0, "19:30", true) })
	proposal := change(0, "00:00", false)
	if proposal["status"] != "pending" || truth(workspaceRow(t, q, "bookings", id)["depart"]) {
		t.Fatal("unreviewed change applied")
	}
	bookingPerson(q, "alex")
	bookingProblem(t, 409, func() { change(0, "21:15", true) })
	q.Approve(str(proposal["id"]), "")
	if workspaceRow(t, q, "bookings", id)["depart"] != "00:00" {
		t.Fatal("lost midnight")
	}
	bookingProblem(t, 409, func() { change(0, "23:45", true) })
	bookingProblem(t, 400, func() { change(1, "25:10", true) })
	if change(1, "", true)["status"] != "applied" || truth(workspaceRow(t, q, "bookings", id)["depart"]) {
		t.Fatal("unable to mark a time unknown")
	}
	bookingProblem(t, 409, func() { change(1, "17:30", true) })
	bookingProblem(t, 400, func() { change(2, "", true) })
}

func TestWorkspaceCutoffUsesDepartureZone(t *testing.T) {
	q := bookingTestRequest(t)
	add := func(date, zone, hour, arriveZone string) string {
		return q.NewBooking(M{"date": date, "kind": "flight", "from": "Tokyo", "to": "Hong Kong", "flightNumber": "EP704", "departureTimezone": zone, "arrivalTimezone": arriveZone, "depart": hour, "travelers": []string{"alex"}}, "manual", nil)
	}
	bookingProblem(t, 400, func() { add("2027-02-09", "Asia/Tokyo", "13:15", "Invalid/Zone") })
	id := add("2027-02-09", "Asia/Tokyo", "13:15", "Asia/Hong_Kong")
	update := func(id, date, clock string, version int) M {
		return q.updateTime(id, M{"confirm": true, "date": date, "bagDropCloses": clock, "version": version})
	}
	bookingProblem(t, 400, func() { update(id, "2027-02-09", "14:16", 0) })
	edit := update(id, "2027-02-09", "13:30", 0)
	v := workspaceRow(t, q, "bookings", id)
	if edit["status"] != "applied" || v["bagDropCloses"] != "12:30" || v["arrivalTimezone"] != "Asia/Hong_Kong" {
		t.Fatal("wrong zone or lost arrival zone")
	}
	bookingProblem(t, 409, func() { update(id, "2027-02-09", "12:50", 0) })
	early := add("2027-02-10", "Asia/Tokyo", "00:25", "Asia/Manila")
	update(early, "2027-02-10", "00:30", 0)
	result := workspaceRow(t, q, "bookings", early)
	if result["bagDropCloses"] != "23:30" || result["bagDropDate"] != "2027-02-09" {
		t.Fatal("previous-day cutoff not preserved")
	}
	// These are invalid in the origin zone even though the trip uses Manila.
	for _, day := range []string{"2027-03-28", "2027-10-31"} {
		flight := add(day, "Europe/Madrid", "10:00", "Europe/Berlin")
		bookingProblem(t, 400, func() { update(flight, day, "02:30", 0) })
		if num(q.bookingRow(flight)["revision"]) != 0 {
			t.Fatal("ambiguous time changed the flight")
		}
	}
}
func TestWorkspaceUnknownVisitsDoNotImplyTransfers(t *testing.T) {
	for _, kind := range []string{"activity", "restaurant"} {
		appointment := M{"id": "visit", "kind": kind, "date": "2027-02-06", "location": "Dinner"}
		leg := M{"id": "boat", "kind": "ferry", "date": "2027-02-06", "from": "Pier", "to": "Island", "depart": "09:00", "arrive": "12:00"}
		if len(transferGaps([]M{leg, appointment})) != 0 {
			t.Fatal("invented an order for a visit with no time")
		}
		appointment["depart"] = "00:00"
		gaps := transferGaps([]M{leg, appointment})
		if len(gaps) != 1 || gaps[0]["previous"] != "visit" {
			t.Fatal("a midnight appointment is real", gaps)
		}
		appointment["depart"] = "19:00"
		gaps = transferGaps([]M{leg, appointment})
		if len(gaps) != 1 || gaps[0]["next"] != "visit" {
			t.Fatal(gaps)
		}
	}
}

func TestWorkspaceTicketInvalidation(t *testing.T) {
	q := bookingTestRequest(t)
	id := q.NewBooking(M{"date": "2027-02-07", "kind": "ferry", "from": "Pier", "to": "Island", "depart": "08:00", "travelers": []string{"alex", "noa", "rai"}}, "manual", nil)
	file := q.PutDocument(M{"booking": id, "requestId": "issue", "name": "t.pdf", "travelers": []any{"noa"}, "file": base64.StdEncoding.EncodeToString([]byte("%PDF-test"))})
	version := func(person string) int { bookingPerson(q, person); return q.documentVersion() }
	before := version("noa")
	other := version("rai")
	bookingPerson(q, "alex")
	edit := q.ProposeTime(M{"booking": id, "reason": "Provider", "time": "09:00"})
	if version("noa") != before {
		t.Fatal("pending proposal invalidated a valid ticket")
	}
	bookingPerson(q, "alex")
	q.Approve(edit, "")
	q.Approve(edit, "")
	if version("rai") != other || version("noa") != before+1 {
		t.Fatal("invalidated the wrong document audience")
	}
	q.Document(str(file["id"]))
	bookingPerson(q, "alex")
	q.revisitSchedule(edit, "undo", M{"version": 1})
	if version("noa") <= before+1 {
		t.Fatal("undo did not refresh the ticket")
	}
	if len(availableTickets(workspaceRow(t, q, "bookings", id))) != 1 {
		t.Fatal("lost access to the original ticket")
	}
}

func TestWorkspaceMailReceiptRedaction(t *testing.T) {
	for _, suffix := range []string{"", " · verificado", " · sin verificar"} {
		if visibleChangeSource("mail-old", "private@example.test"+suffix) != "Correo"+suffix {
			t.Fatal("sender exposed")
		}
	}
	for _, kind := range []string{"revision", "duplicate", "conflict"} {
		if revisitAction(M{"kind": kind, "status": "applied", "actor": "alex"}, 1, M{"depart": "15:45"}) != "" {
			t.Fatal("unsafe restoration")
		}
	}
	c := M{"kind": "proposal", "status": "applied", "actor": "alex", "automatic": true}
	if revisitAction(c, 1, M{"depart": "15:45"}) != "" {
		t.Fatal("automatic mail requires original review")
	}
	c["automatic"] = false
	for _, patch := range []M{{"cancelled": true}, {"travelers": []any{"sam"}}, {"departureTerminal": "A"}, {"private": M{}}} {
		if revisitAction(c, 1, patch) != "" {
			t.Fatal("invalid restoration", patch)
		}
	}
}
