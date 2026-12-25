package domain

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"unicode/utf16"

	"golang.org/x/text/cases"
)

// Existing receipts hash compact sorted JSON with non-ASCII characters escaped.
// Preserve that representation so retries across an update remain idempotent.
func bookingDigest(value any) string {
	return digest(bookingASCII(value))
}

func bookingASCII(value any) string {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	check(enc.Encode(value))
	raw := strings.TrimSuffix(buf.String(), "\n")
	if strings.IndexFunc(raw, func(r rune) bool { return r >= 127 }) < 0 {
		return raw
	}
	var ascii strings.Builder
	ascii.Grow(len(raw))
	for _, r := range raw {
		if r < 127 {
			ascii.WriteByte(byte(r))
		} else if r <= 0xffff {
			fmt.Fprintf(&ascii, "\\u%04x", r)
		} else {
			hi, lo := utf16.EncodeRune(r)
			fmt.Fprintf(&ascii, "\\u%04x\\u%04x", hi, lo)
		}
	}
	return ascii.String()
}

func bookingFold(s string) string { return cases.Fold().String(strings.Join(strings.Fields(s), " ")) }
func bookingIdentity(b M) ([]any, string, string) {
	travelers := []string{}
	for _, item := range arr(b["travelers"]) {
		travelers = append(travelers, str(item))
	}
	slices.Sort(travelers)
	identity := []any{b["kind"], b["date"], travelers}
	for _, k := range []string{"from", "to", "location"} {
		identity = append(identity, bookingFold(str(b[k])))
	}
	p := obj(b["private"])
	var service string
	switch b["kind"] {
	case "flight":
		service = bookingCompact(itineraryNumber(str(b["flightNumber"]), str(p["locator"]), str(p["groupLocator"])))
	case "train":
		service = strings.ToUpper(strings.Join(strings.Fields(str(b["trainNumber"])), ""))
	case "cruise":
		service = bookingFold(str(b["ship"]))
	}
	return identity, service, bookingFold(str(p["locator"]))
}
func (q *Request) checkExisting(legs []M, confirm string) {
	type incomingLeg struct {
		position         int
		service, locator string
	}
	incoming := map[string][]incomingLeg{}
	identities := []any{}
	days := []string{}
	for i, b := range legs {
		identity, service, locator := bookingIdentity(b)
		identities = append(identities, []any{identity, service, locator, b["depart"], b["checkIn"]})
		if locator != "" {
			days = append(days, str(b["date"]))
			k := jsonText(identity)
			incoming[k] = append(incoming[k], incomingLeg{i + 1, service, locator})
		}
	}
	if len(days) == 0 {
		return
	}
	assistant := legs[0]["source"] == "assistant"
	ids := []string{}
	matches := []any{}
	positions := map[int]bool{}
	for _, row := range q.Rows(`SELECT id,data,revision FROM bookings WHERE trip=? AND json_extract(data,'$.date') IN (SELECT value FROM json_each(?)) ORDER BY id`, q.Trip, jsonText(days)) {
		b := readBooking(row["data"])
		if !canRead(b, str(q.Member["id"])) {
			continue
		}
		identity, service, locator := bookingIdentity(b)
		found := false
		for _, candidate := range incoming[jsonText(identity)] {
			if (candidate.service == "" || service == "" || service == candidate.service) && (assistant || candidate.locator == locator) {
				found = true
				positions[candidate.position] = true
			}
		}
		if found {
			ids = append(ids, str(row["id"]))
			matches = append(matches, []any{row["id"], row["revision"]})
		}
	}
	if len(ids) == 0 {
		return
	}
	signature := bookingDigest([]any{q.Trip, q.Member["id"], identities, matches})
	if confirm != signature {
		review := M{"bookings": ids, "confirmDistinct": signature}
		if len(legs) > 1 {
			review["legPositions"] = slices.Sorted(maps.Keys(positions))
		}
		failReview(409, "Ya hay una reserva con el mismo localizador, fecha, trayecto y viajeros.", review)
	}
}

const bookingChanged = "La reserva ha cambiado. Revisa los datos actuales antes de continuar."
const invalidEdits = "Esta reserva no admite esos cambios."
const invalidFlight = "Indica el código de la aerolínea y el número de vuelo, por ejemplo PR2680."
const reviewRequired = "Necesitas permiso de revisión sobre esta reserva."

func (q *Request) correction(b, edits M) M {
	kind := str(b["kind"])
	place := []string{"from", "to"}
	if bookingHas(b, "location") {
		place = []string{"location"}
	}
	shared := slices.Clone(bookingPointNames[kind])
	schedule := []string{"date", "time"}
	if kind == "stay" {
		schedule = append(schedule, "checkOutDate")
	} else {
		schedule = append(schedule, "arrive", "arriveDate")
	}
	switch kind {
	case "train":
		shared = append(shared, "trainNumber", "platform")
	case "cruise":
		shared = append(shared, "ship")
	case "flight":
		shared = append(shared, "departureTimezone", "arrivalTimezone")
		schedule = append(schedule, "flightNumber", "bagDropCloses", "bagDropDate")
		if bookingHas(edits, "flightNumber") {
			field(edits, "flightNumber", 160, true)
		}
	}
	needsSchedule := false
	for k := range edits {
		if slices.Contains(schedule, k) {
			needsSchedule = true
		} else if !slices.Contains(place, k) && !slices.Contains(shared, k) {
			fail(400, invalidEdits)
		}
	}
	patch := M{}
	if needsSchedule {
		patch = q.schedulePatch(b, bookingMerged(M{"time": pickBooking(b, "checkIn", "depart")}, edits))
		if bookingHas(patch, "flightNumber") && publicFlightNumber(bookingMerged(b, patch)) == "" {
			fail(400, invalidFlight)
		}
	}
	for k := range edits {
		if slices.Contains(schedule, k) {
			continue
		}
		value := field(edits, k, 160, slices.Contains(place, k))
		if k == "departureTimezone" {
			value = departureZone(edits)
		} else if k == "arrivalTimezone" {
			value = arrivalZone(edits)
		}
		if value != str(b[k]) {
			patch[k] = value
		}
	}
	if len(patch) == 0 {
		fail(400, "Modifica al menos un dato de la reserva.")
	}
	return patch
}

func (q *Request) ProposeBookingChange(d M) M {
	id := field(d, "booking", 160, true)
	row := q.One("SELECT * FROM booking_records WHERE trip=? AND id=?", q.Trip, id)
	b := readBooking(row["data"])
	if row == nil || !canRead(b, str(q.Member["id"])) {
		fail(404, "Reserva no disponible para este perfil.")
	}
	q.Writer()
	reason := field(d, "reason", 160, true)
	revision := version(M{"version": d["revision"]})
	edits := maps.Clone(d)
	for _, k := range []string{"booking", "reason", "revision", "operation", "requestId"} {
		delete(edits, k)
	}
	cid := "review-" + bookingDigest([]any{q.Trip, q.Member["id"], id, revision, d["operation"], edits, reason})
	if prior := q.One("SELECT status FROM changes WHERE trip=? AND id=?", q.Trip, cid); prior != nil {
		return M{"id": cid, "status": prior["status"]}
	}
	if revision != num(row["revision"]) || truth(row["cancelled"]) {
		fail(409, bookingChanged)
	}
	var subject string
	var patch M
	switch {
	case d["operation"] == "cancel" && len(edits) == 0:
		subject = "Cancelación en TripPanel"
		patch = M{"cancelled": true}
	case d["operation"] == "correct":
		subject = "Corrección de reserva"
		patch = q.correction(b, edits)
	default:
		fail(400, invalidEdits)
	}
	q.SaveChange(cid, row, "revision", subject, reason, str(q.Member["name"]), now(), patch)
	return M{"id": cid, "status": "pending"}
}
func (q *Request) declineBookingChange(id string) M {
	r := q.One(`SELECT b.data,b.cancelled,b.revision,c.kind,c.status,c.base,c.actor
 FROM changes c JOIN booking_records b ON c.trip=b.trip AND c.booking=b.id
 WHERE c.trip=? AND c.id=? AND c.kind IN ('revision','conflict','proposal')`, q.Trip, id)
	if r == nil || !canRead(readBooking(r["data"]), str(q.Member["id"])) {
		fail(404, "Propuesta no disponible.")
	}
	if q.Member["role"] != "reviewer" {
		fail(403, reviewRequired)
	}
	expected, target := "pending", "closed"
	if r["kind"] == "conflict" {
		expected = "recorded"
	}
	if r["kind"] == "revision" {
		target = "declined"
	}
	result := M{"id": id, "status": target}
	if r["status"] == target && r["actor"] != nil {
		return result
	}
	if r["status"] != expected || truth(r["cancelled"]) || r["revision"] != r["base"] {
		fail(409, bookingChanged)
	}
	q.Exec("UPDATE changes SET status=?,actor=? WHERE trip=? AND id=? AND status=?", target, q.Member["id"], q.Trip, id, expected)
	if target == "closed" {
		q.Exec("UPDATE mail_receipts SET state='closed' WHERE trip=? AND change_id=? AND state=?", q.Trip, id, r["kind"])
	}
	return result
}
func (q *Request) reconcileBooking(id string, patch M) {
	for _, slot := range []string{"from", "to", "location"} {
		if bookingHas(patch, slot) {
			q.Exec(`INSERT INTO booking_places VALUES(?,?,?,NULL,NULL,1) ON CONFLICT(trip,booking,slot) DO UPDATE SET lat=NULL,lon=NULL,version=version+1`, q.Trip, id, slot)
		}
	}
	for _, k := range []string{"from", "to", "departureTerminal", "arrivalTerminal", "departurePier", "arrivalPier"} {
		if bookingHas(patch, k) {
			q.Exec("UPDATE connection_estimates SET minimum=NULL,maximum=NULL,source=NULL,version=version+1 WHERE trip=? AND (arriving=? OR departing=?)", q.Trip, id, id)
			break
		}
	}
	if patch["cancelled"] != true {
		return
	}
	q.Exec("DELETE FROM mail_rules WHERE trip=? AND booking=?", q.Trip, id)
	for _, channel := range []string{"email", "push"} {
		q.Exec("DELETE FROM "+channel+"_outbox WHERE booking=? AND state='queued' AND subscription IN (SELECT id FROM "+channel+"_subscriptions WHERE trip=?)", id, q.Trip)
	}
}
