package domain

import (
	"strings"
	"time"
)

// Browser-only annotations do not belong in TripView. That projection is also
// used for assistants, calendar downloads, shared links and offline copies.
func (q *Request) addWorkspaceDetails(v M) {
	if !q.MCP && v["demo"] == false && q.Member["role"] != "viewer" && q.App.TabUpOrigin() != "" {
		v["tabUpOrigin"] = q.App.TabUpOrigin()
	}
	bookings := map[string]M{}
	for _, raw := range arr(v["bookings"]) {
		b := obj(raw)
		if b["canPropose"] == true {
			bookings[str(b["id"])] = b
		}
	}
	if v["owner"] == true && len(bookings) > 0 {
		for _, r := range q.Rows("SELECT booking,booker,version FROM booking_bookers WHERE trip=? AND member=?", q.Trip, q.Member["id"]) {
			if b := bookings[str(r["booking"])]; b != nil {
				b["booker"] = M{"member": str(r["booker"]), "version": r["version"]}
			}
		}
	}
	if q.Member["role"] != "reviewer" {
		return
	}
	busy, seen := map[string]bool{}, map[string]bool{}
	for _, raw := range arr(v["changes"]) {
		c := obj(raw)
		seen[str(c["id"])] = true
		if c["status"] == "pending" {
			busy[str(c["booking"])] = true
		}
	}
	for _, raw := range arr(v["changes"]) {
		c := obj(raw)
		id, booking := str(c["id"]), str(c["booking"])
		b := bookings[booking]
		if b != nil && !busy[booking] && !seen[reopenedID(id)] {
			if action := revisitAction(c, num(b["revision"]), obj(c["patch"])); action != "" {
				c["revisit"] = action
			}
		}
	}
}

func (q *Request) saveBooker(id string, d M) M {
	q.Owner()
	q.Writer()
	q.accessibleBooking(id)
	expected := version(d)
	if !bookingHas(d, "member") {
		fail(400, "Selecciona los viajeros de la reserva.")
	}
	member := field(d, "member", 160, false)
	var selected any
	if member != "" {
		if q.One("SELECT id FROM members WHERE trip=? AND id=?", q.Trip, member) == nil {
			fail(400, "Selecciona los viajeros de la reserva.")
		}
		selected = member
	}
	current := q.One("SELECT booker,version FROM booking_bookers WHERE trip=? AND booking=? AND member=?", q.Trip, id, q.Member["id"])
	if member == str(current["booker"]) {
		return M{"version": num(current["version"])}
	}
	if expected != num(current["version"]) {
		fail(409, bookingChanged)
	}
	q.Exec(`INSERT INTO booking_bookers(trip,booking,member,booker,version) VALUES(?,?,?,?,?)
 ON CONFLICT(trip,member,booking) DO UPDATE SET booker=excluded.booker,version=excluded.version`, q.Trip, id, q.Member["id"], selected, expected+1)
	return M{"version": expected + 1}
}

// A short editor for open-ended visits and flight deadlines. It has the same
// review boundary as the full editor. Only reviewers can explicitly confirm.
func (q *Request) updateTime(id string, d M) M {
	q.Writer()
	row := q.bookingRow(id)
	b := readBooking(row["data"])
	if !canRead(b, str(q.Member["id"])) {
		fail(404, "Reserva no disponible.")
	}
	confirm := d["confirm"] == true
	if confirm && q.Member["role"] != "reviewer" {
		fail(403, reviewRequired)
	}
	base := version(d)
	if base != num(row["revision"]) || q.One("SELECT 1 FROM changes WHERE trip=? AND booking=? AND status='pending'", q.Trip, id) != nil {
		fail(409, bookingChanged)
	}
	input := M{}
	switch {
	case bookingVisit(str(b["kind"])) && !truth(b["arrive"]) && bookingHas(d, "time"):
		input["time"] = timeField(d, "time", false)
	case b["kind"] == "flight" && bookingHas(d, "bagDropCloses"):
		clock := timeField(d, "bagDropCloses", true)
		date := scheduleDay(d, "date", true)
		zone := q.tripZone()
		origin := pickBooking(b, "departureTimezone")
		if origin == "" {
			origin = zone
		}
		t := localInstant(date, clock, origin)
		if t == nil || bookingZone(zone) == nil {
			fail(400, "La hora debe identificar un instante inequívoco en la zona del viaje.")
		}
		local := t.In(bookingZone(zone))
		day, hour := local.Format(time.DateOnly), local.Format("15:04")
		if round := localInstant(day, hour, zone); round == nil || !round.Equal(*t) {
			fail(400, "La hora debe identificar un instante inequívoco en la zona del viaje.")
		}
		input = M{"time": b["depart"], "bagDropCloses": hour, "bagDropDate": day}
	default:
		fail(400, invalidEdits)
	}
	patch := q.schedulePatch(b, input)
	if len(patch) == 0 {
		fail(400, "El horario coincide con el vigente.")
	}
	change := key()
	q.SaveChange(change, row, "proposal", "Propuesta de horario", "", str(q.Member["name"]), now(), patch)
	if confirm {
		q.Approve(change, "")
		return M{"id": change, "status": "applied"}
	}
	return M{"id": change, "status": "pending"}
}

func reopenedID(id string) string { return "reopen-" + digest(id) }

// Only a reviewed schedule can be revisited. In particular, this is never
// an alternate route around a cancellation, a change of travelers, or the
// validation of the original mail receipt.
func revisitAction(c M, revision int, patch M) string {
	id := str(c["id"])
	if c["kind"] != "proposal" || !truth(c["actor"]) || truth(c["automatic"]) || len(patch) == 0 ||
		strings.HasPrefix(id, "review-") || strings.HasPrefix(id, "undo-") {
		return ""
	}
	for k := range patch {
		switch k {
		case "date", "depart", "arrive", "arriveDate", "flightNumber", "bagDropDate", "bagDropCloses", "checkIn", "checkOutDate":
		default:
			return ""
		}
	}
	base := num(c["base"])
	switch {
	case c["status"] == "applied" && revision == base+1:
		return "undo"
	case c["status"] == "closed" && revision == base && !strings.HasPrefix(id, "mail-"):
		return "reopen"
	}
	return ""
}

func (q *Request) revisitSchedule(id, action string, d M) M {
	if q.Member["role"] != "reviewer" {
		fail(403, reviewRequired)
	}
	c := q.One(`SELECT c.*,EXISTS(SELECT 1 FROM mail_receipts m WHERE m.trip=c.trip AND m.change_id=c.id AND m.state='automatic') AS automatic
 FROM changes c WHERE c.trip=? AND c.id=?`, q.Trip, id)
	if c == nil || !truth(c["booking"]) {
		fail(404, "Propuesta no disponible.")
	}
	r := q.bookingRow(str(c["booking"]))
	b := readBooking(r["data"])
	if !canRead(b, str(q.Member["id"])) {
		fail(404, "Propuesta no disponible.")
	}
	expected := version(d)
	patch := unpackCutoff(decode(c["patch"]))
	if revisitAction(c, expected, patch) != action {
		fail(409, bookingChanged)
	}
	next := reopenedID(id)
	if existing := q.One("SELECT status FROM changes WHERE trip=? AND id=?", q.Trip, next); existing != nil {
		return M{"id": next, "status": existing["status"]}
	}
	if expected != num(r["revision"]) || q.One("SELECT id FROM changes WHERE trip=? AND booking=? AND status='pending' LIMIT 1", q.Trip, r["id"]) != nil {
		fail(409, bookingChanged)
	}
	if action == "undo" {
		// Compensate in the same transaction. Keep both versions and all
		// notices. Only a server-recorded previous value can be restored.
		prior := decode(c["previous"])
		restore := M{}
		for k, value := range patch {
			if !bookingHas(prior, k) || str(b[k]) != str(value) {
				fail(409, bookingChanged)
			}
			restore[k] = str(prior[k])
		}
		undo := "undo-" + digest(id)
		q.SaveChange(undo, r, "proposal", "Horario restaurado", "", str(q.Member["name"]), now(), restore)
		q.Approve(undo, "")
		r = q.bookingRow(str(c["booking"]))
	}
	q.SaveChange(next, r, "proposal", "Propuesta reabierta", str(c["body"]), visibleChangeSource(id, str(c["source"])), now(), patch)
	return M{"id": next, "status": "pending"}
}

// Only exact, consecutive server-generated inverses restore a ticket. A file
// added during the intervening schedule stays on that previous schedule.
type reversals map[string]map[int]bool

func (q *Request) scheduleReversals() reversals {
	if q.Member == nil {
		return nil
	}
	byBooking := reversals{}
	for _, r := range q.Rows(`SELECT u.booking,u.base,u.id,c.id AS original FROM changes u JOIN changes c ON c.trip=u.trip AND c.booking=u.booking AND c.base=u.base-1 AND c.status='applied'
 WHERE u.trip=? AND u.id GLOB 'undo-*' AND length(u.id)=69 AND u.status='applied' AND u.base>0`, q.Trip) {
		if str(r["id"]) != "undo-"+digest(str(r["original"])) {
			continue
		}
		id := str(r["booking"])
		if byBooking[id] == nil {
			byBooking[id] = map[int]bool{}
		}
		byBooking[id][num(r["base"])+1] = true
	}
	return byBooking
}

func (undo reversals) matches(id string, current, issued int) bool {
	for current > issued && undo[id][current] {
		current -= 2
	}
	return current == issued
}
