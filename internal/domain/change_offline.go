package domain

import (
	"maps"
	"slices"
	"strconv"
)

func bookingSchedule(b M) M {
	current := M{"start": []any{b["date"], pickBooking(b, "checkIn", "depart")}}
	if b["kind"] == "stay" {
		current["checkout"] = str(b["checkOutDate"])
	} else {
		current["end"] = []any{str(b["arriveDate"]), str(b["arrive"])}
	}
	if b["kind"] == "flight" {
		current["bagDrop"] = []any{str(b["bagDropDate"]), str(b["bagDropCloses"])}
	}
	return current
}
func normalizeSchedule(group string, value any, kind string) any {
	if group == "checkout" {
		return scheduleDay(M{"value": value}, "value", false)
	}
	pair := arr(value)
	if v, ok := value.(string); ok && group == "bagDrop" {
		pair = []any{"", v}
	}
	if len(pair) != 2 {
		fail(400, "Indica la fecha y la hora del tramo.")
	}
	start := group == "start"
	d := M{"date": pair[0], "time": pair[1]}
	day := scheduleDay(d, "date", start)
	clock := timeField(d, "time", start && kind != "transfer" && kind != "stay" || !start && (kind == "car" || kind == "cruise" || day != ""))
	return []any{day, clock}
}
func scheduleFingerprint(schedule M) M {
	if drop := arr(schedule["bagDrop"]); len(drop) == 2 && drop[0] == "" {
		return bookingMerged(schedule, M{"bagDrop": drop[1]})
	}
	return schedule
}
func (q *Request) reconcileSchedule(submit bool) M {
	q.Writer()
	d := q.Data
	patch := obj(d["patch"])
	validKeys := []string{"format", "trip", "member", "booking", "version", "base", "edits", "reason"}
	if len(patch) != len(validKeys) || slices.ContainsFunc(validKeys, func(k string) bool { return !bookingHas(patch, k) }) || patch["format"] != "trippanel-schedule-v1" || patch["trip"] != q.Trip || patch["member"] != q.Member["id"] {
		fail(400, "Selecciona un horario de este viaje y perfil.")
	}
	id := field(patch, "booking", 160, true)
	row := q.bookingRow(id)
	b := readBooking(row["data"])
	if !canRead(b, str(q.Member["id"])) {
		fail(404, "Reserva no disponible para este perfil.")
	}
	original, revision := version(patch), num(row["revision"])
	if original > revision {
		fail(409, "El archivo corresponde a una revisión posterior de la reserva.")
	}
	current := bookingSchedule(b)
	base, edits := maps.Clone(obj(patch["base"])), maps.Clone(obj(patch["edits"]))
	const invalid = "El archivo debe contener los horarios modificados de esta reserva."
	if len(edits) == 0 || len(edits) != len(base) {
		fail(400, invalid)
	}
	reason := field(patch, "reason", 160, true)
	for k := range edits {
		if !bookingHas(current, k) || !bookingHas(base, k) {
			fail(400, invalid)
		}
		base[k], edits[k] = normalizeSchedule(k, base[k], str(b["kind"])), normalizeSchedule(k, edits[k], str(b["kind"]))
		if jsonText(base[k]) == jsonText(edits[k]) {
			fail(400, "El archivo incluye un horario sin modificar.")
		}
		if original == revision && jsonText(base[k]) != jsonText(current[k]) {
			fail(409, "El horario de origen del archivo no coincide con esa revisión.")
		}
	}
	canonical := bookingMerged(patch, M{"base": scheduleFingerprint(base), "edits": scheduleFingerprint(edits), "reason": reason})
	prefix := "offline-" + bookingDigest(canonical) + "-"
	prior := q.One("SELECT id,status,base,actor FROM changes WHERE trip=? AND id GLOB ? ORDER BY base DESC LIMIT 1", q.Trip, prefix+"*")
	if prior != nil && (prior["status"] == "applied" || num(prior["base"]) == revision || prior["status"] == "closed" && prior["actor"] != nil) {
		return M{"proposal": prior["id"], "status": prior["status"]}
	}
	changes := []M{}
	for _, k := range []string{"start", "end", "checkout", "bagDrop"} {
		if bookingHas(edits, k) && jsonText(edits[k]) != jsonText(current[k]) {
			changes = append(changes, M{"field": k, "original": base[k], "current": current[k], "edited": edits[k], "conflict": jsonText(base[k]) != jsonText(current[k])})
		}
	}
	if !submit {
		title := str(b["location"])
		if title == "" {
			title = str(b["from"]) + " → " + str(b["to"])
		}
		return M{"booking": id, "title": title, "kind": b["kind"], "schedule": current, "service": pickBooking(b, "flightNumber", "trainNumber"), "version": revision, "reason": reason, "changes": changes, "staleProposal": prior != nil}
	}
	if !bookingInteger(d["reviewVersion"]) || num(d["reviewVersion"]) != revision {
		fail(409, "El horario cambió durante la revisión. Compara los valores de nuevo.")
	}
	const choose = "Elige el horario que quieres conservar para cada conflicto."
	choices, ok := d["choices"].(M)
	if !ok && bookingHas(d, "choices") {
		fail(400, choose)
	}
	conflicts, selected := 0, 0
	for _, change := range changes {
		k := str(change["field"])
		if change["conflict"] == true {
			conflicts++
			if choices[k] != "file" && choices[k] != "trip" {
				fail(400, choose)
			}
			if choices[k] == "trip" {
				continue
			}
		}
		current[k] = change["edited"]
		selected++
	}
	if len(choices) != conflicts {
		fail(400, choose)
	}
	if selected == 0 {
		return M{"status": "unchanged"}
	}
	start := arr(current["start"])
	args := M{"booking": id, "date": start[0], "time": start[1], "reason": reason}
	if end := arr(current["end"]); len(end) == 2 {
		args["arriveDate"], args["arrive"] = end[0], end[1]
	}
	if value, ok := current["checkout"]; ok {
		args["checkOutDate"] = value
	}
	if drop := arr(current["bagDrop"]); len(drop) == 2 {
		args["bagDropDate"], args["bagDropCloses"] = drop[0], drop[1]
	}
	return M{"proposal": q.proposeSchedule(args, prefix+strconv.Itoa(revision)), "status": "pending"}
}
