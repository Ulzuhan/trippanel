package domain

import (
	"maps"
	"strings"
)

func (q *Request) SaveChange(id string, row M, kind, subject, body, source, received string, patch M) {
	b := readBooking(row["data"])
	if (bookingHas(patch, "bagDropDate") || bookingHas(patch, "bagDropCloses")) && (truth(patch["bagDropDate"]) || truth(b["bagDropDate"])) {
		effective := bookingMerged(b, patch)
		patch = bookingMerged(patch, M{"bagDropDate": str(effective["bagDropDate"]), "bagDropCloses": str(effective["bagDropCloses"])})
	}
	previous := M{}
	for k := range patch {
		previous[k] = b[k]
	}
	state := "recorded"
	if kind == "proposal" || kind == "revision" {
		state = "pending"
	}
	q.Exec("INSERT OR IGNORE INTO changes VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL)", q.Trip, id, row["id"], kind, subject, body, source, received, row["revision"], jsonText(storedCutoff(patch)), jsonText(previous), state)
}

func (q *Request) Replay(id string) {
	q.Owner()
	if !truth(q.One("SELECT demo FROM trips WHERE id=?", q.Trip)["demo"]) {
		fail(400, "El buzón de ejemplo solo existe en el viaje ficticio.")
	}
	known := map[string]bool{}
	for _, r := range q.Rows("SELECT id FROM changes WHERE trip=?", q.Trip) {
		known[str(r["id"])] = true
	}
	if known[id] {
		return
	}
	var msg M
	for _, raw := range arr(demo["messages"]) {
		if m := obj(raw); !known[str(m["id"])] {
			msg = m
			break
		}
	}
	if msg == nil || msg["id"] != id {
		fail(409, "Actualiza el buzón antes de continuar.")
	}
	subject, body := str(msg["subject"]), str(msg["body"])
	candidates := matchBookings(q.Rows("SELECT * FROM bookings WHERE trip=?", q.Trip), body)
	var row M
	kind, patch := "conflict", M{}
	if len(candidates) == 1 {
		row = candidates[0]
		b := readBooking(row["data"])
		same := bookingIncludes(msg["attachments"], str(obj(b["private"])["attachment"]))
		kind, patch = q.ClassifyNotice(b, subject, body, same)
	}
	q.SaveChange(id, row, kind, subject, body, str(msg["from"]), str(msg["receivedAt"]), patch)
}

func (q *Request) schedulePatch(b, d M) M {
	kind := str(b["kind"])
	start := "depart"
	if kind == "stay" {
		start = "checkIn"
	}
	updated := M{start: timeField(d, "time", kind != "transfer" && kind != "stay" && !bookingVisit(kind))}
	if !bookingHas(d, "time") {
		fail(400, "Indica el horario de inicio.")
	}
	if bookingHas(d, "date") {
		updated["date"] = scheduleDay(d, "date", true)
	}
	day := str(b["date"])
	if updated["date"] != nil {
		day = str(updated["date"])
	}
	if kind == "stay" {
		updated["checkOutDate"] = checkOutDate(bookingMerged(b, d), day)
	} else {
		if bookingHas(d, "arrive") {
			updated["arrive"] = timeField(d, "arrive", false)
		}
		if bookingHas(d, "arriveDate") {
			updated["arriveDate"] = scheduleDay(d, "arriveDate", false)
		}
		effective := bookingMerged(b, updated)
		if truth(effective["arriveDate"]) && !truth(effective["arrive"]) {
			fail(400, "Indica también la hora de fin.")
		}
	}
	if kind == "flight" {
		if bookingHas(d, "flightNumber") {
			number := field(d, "flightNumber", 160, false)
			p := obj(b["private"])
			if number != "" && itineraryNumber(number, str(p["locator"]), str(p["groupLocator"])) == "" {
				fail(400, "El número de vuelo debe ser distinto del localizador privado.")
			}
			if number != "" {
				updated["flightNumber"] = number
			}
		}
		closes := str(b["bagDropCloses"])
		if bookingHas(d, "bagDropCloses") {
			closes = timeField(d, "bagDropCloses", false)
		}
		cutoff, exists := d["bagDropDate"]
		if !exists {
			cutoff = ""
			if closes != "" {
				cutoff = str(b["bagDropDate"])
			}
		}
		updated["bagDropDate"] = bagDropDate(M{"bagDropDate": cutoff}, day, str(updated[start]), closes)
		updated["bagDropCloses"] = closes
	}
	effective := bookingMerged(b, updated)
	q.validateArrival(effective)
	changes := M{}
	for k, v := range updated {
		if v != str(b[k]) {
			changes[k] = v
		}
	}
	if len(changes) > 0 {
		zone := q.tripZone()
		for k, dayField := range map[string]string{start: "date", "arrive": "arriveDate", "bagDropCloses": "bagDropDate"} {
			dayChanged := bookingHas(changes, dayField) || bookingHas(changes, "date") && !truth(effective[dayField])
			if clock := str(effective[k]); clock != "" && (dayChanged || bookingHas(changes, k)) && localInstant(bookingWhen(effective, k), clock, zone) == nil {
				fail(400, "La hora debe identificar un instante inequívoco en la zona del viaje.")
			}
		}
	}
	return changes
}
func (q *Request) ProposeTime(d M) string { return q.proposeSchedule(d, "") }
func (q *Request) proposeSchedule(d M, id string) string {
	row := q.bookingRow(field(d, "booking", 160, true))
	b := readBooking(row["data"])
	if q.Member["role"] == "viewer" || !canRead(b, str(q.Member["id"])) {
		fail(403, "Necesitas acceso a la reserva.")
	}
	patch := q.schedulePatch(b, d)
	if bookingHas(patch, "flightNumber") && publicFlightNumber(bookingMerged(b, patch)) == "" {
		fail(400, invalidFlight)
	}
	if len(patch) == 0 {
		fail(400, "El horario coincide con el vigente.")
	}
	subject := "Propuesta de horario"
	if id != "" {
		subject += " sin conexión"
	} else {
		id = key()
	}
	q.SaveChange(id, row, "proposal", subject, field(d, "reason", 160, true), str(q.Member["name"]), now(), patch)
	return id
}

func (q *Request) Approve(id, confirm string) M {
	c := q.One("SELECT * FROM changes WHERE trip=? AND id=?", q.Trip, id)
	if c == nil || c["kind"] != "proposal" && c["kind"] != "revision" && c["status"] != "superseded" {
		fail(404, "Propuesta no disponible.")
	}
	r := q.One("SELECT * FROM booking_records WHERE trip=? AND id=?", q.Trip, c["booking"])
	if r == nil {
		fail(404, "Reserva no disponible.")
	}
	b := readBooking(r["data"])
	if q.Member["role"] != "reviewer" || !canRead(b, str(q.Member["id"])) {
		fail(403, reviewRequired)
	}
	if c["status"] == "superseded" {
		return M{"status": "review", "id": id + "-revised"}
	}
	if c["status"] == "applied" {
		return M{}
	}
	if truth(r["cancelled"]) || c["status"] != "pending" || r["revision"] != c["base"] {
		fail(409, "La reserva ha cambiado. Revisa el horario y crea una propuesta nueva.")
	}
	patch := unpackCutoff(decode(c["patch"]))
	cancelled := truth(patch["cancelled"])
	if cancelled && confirm != r["id"] {
		fail(409, "Confirma qué reserva quieres cancelar solo en TripPanel.")
	}
	if strings.HasPrefix(id, "mail-") {
		receipt := q.One("SELECT subject,body FROM mail_receipts WHERE trip=? AND change_id=? ORDER BY rowid LIMIT 1", q.Trip, id)
		if receipt != nil {
			kind, current := q.ClassifyNotice(b, str(receipt["subject"]), str(receipt["body"]), false)
			if kind != "proposal" || jsonText(bookingMerged(b, current)) != jsonText(bookingMerged(b, patch)) {
				replacement := id + "-revised"
				q.Exec("UPDATE changes SET kind='conflict',status='superseded',patch='{}',previous='{}',subject='Propuesta anterior sustituida' WHERE trip=? AND id=?", q.Trip, id)
				subject := "Aviso de horario revisado"
				if kind == "proposal" {
					subject = "Reprogramación por revisar"
				}
				q.SaveChange(replacement, r, kind, subject, str(c["body"]), str(c["source"]), str(c["received"]), current)
				q.Exec("UPDATE mail_receipts SET change_id=?,state=? WHERE trip=? AND change_id=?", replacement, kind, q.Trip, id)
				return M{"status": "review", "id": replacement}
			}
		}
	}
	data := str(r["data"])
	if !cancelled {
		maps.Copy(b, patch)
		separateFlightNumber(b)
		if b["kind"] == "cruise" {
			q.validateArrival(b)
		}
		data = jsonText(storedBooking(b))
	}
	q.notifyTicketRevision(str(r["id"]), b)
	q.Exec("UPDATE booking_records SET data=?,revision=revision+1,updated=?,cancelled=? WHERE trip=? AND id=?", data, now(), cancelled, q.Trip, r["id"])
	q.Exec("UPDATE changes SET status='applied',actor=? WHERE trip=? AND id=?", q.Member["id"], q.Trip, id)
	q.Exec("UPDATE changes SET status='closed' WHERE trip=? AND booking=? AND status='pending' AND base<=?", q.Trip, r["id"], r["revision"])
	if c["kind"] == "revision" {
		q.reconcileBooking(str(r["id"]), patch)
	}
	for _, person := range arr(b["travelers"]) {
		q.Exec("INSERT INTO notices VALUES(?,?,?)", q.Trip, id, person)
	}
	return M{}
}
