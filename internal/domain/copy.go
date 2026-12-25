package domain

import (
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"time"
)

func shiftDay(day string, offset int) string {
	if day == "" {
		return ""
	}
	t, err := time.Parse(time.DateOnly, day)
	t = t.AddDate(0, 0, offset)
	if err != nil || t.Year() < 1 || t.Year() > 9999 {
		fail(400, "Las fechas del plan quedan fuera del calendario.")
	}
	return t.Format(time.DateOnly)
}
func dayOffset(start, end string) int {
	a, _ := time.Parse(time.DateOnly, start)
	b, _ := time.Parse(time.DateOnly, end)
	return int((b.Unix() - a.Unix()) / 86400)
}
func (q *Request) copyRoute() M {
	a := q.Action
	if a[0] == "checklist-templates" {
		if len(a) == 1 && !q.Write {
			return M{"templates": q.Rows(`SELECT t.id,t.name,json_array_length(t.items) AS count,u.trip IS NOT NULL AS applied
 FROM checklist_templates t LEFT JOIN checklist_template_uses u ON u.trip=? AND u.principal=t.principal AND u.template=t.id
 WHERE t.principal=? AND t.deleted=0 ORDER BY t.name,t.rowid`, q.Trip, q.Session)}
		}
		if len(a) == 2 {
			if q.Write {
				return q.saveTemplate(a[1])
			}
			return q.useTemplate(a[1], "preview")
		}
		if len(a) == 3 && q.Write && (a[2] == "apply" || a[2] == "remove") {
			return q.useTemplate(a[1], a[2])
		}
	}
	if a[0] == "duplicate" && q.Write && len(a) == 2 {
		return q.duplicate(a[1])
	}
	if a[0] == "planned" && q.Write && len(a) == 3 && (a[2] == "confirm" || a[2] == "discard") {
		return q.resolvePlan(a[1], a[2] == "discard")
	}
	fail(404, "Ruta desconocida.")
	return nil
}
func (q *Request) duplicate(request string) M {
	if !itemID.MatchString(request) {
		fail(400, "Identificador de copia no válido.")
	}
	title := field(q.Data, "title", 160, true)
	day := bookingDay(field(q.Data, "date", 160, true), "Indica la fecha de inicio del nuevo viaje.")
	sections := []string{}
	for _, raw := range arr(q.Data["sections"]) {
		k := str(raw)
		switch k {
		case "itinerary", "ideas", "checklist", "notes":
			sections = append(sections, k)
		default:
			fail(400, "Selecciona qué partes del viaje quieres copiar.")
		}
	}
	if len(sections) == 0 {
		fail(400, "Selecciona qué partes del viaje quieres copiar.")
	}
	slices.Sort(sections)
	sections = slices.Compact(sections)
	intent := jsonText([]any{title, day, sections})
	args := []any{q.Trip, q.Member["id"], request}
	if r := q.One("SELECT intent,destination FROM trip_duplicates WHERE source=? AND member=? AND request=?", args...); r != nil {
		var previous any
		check(json.Unmarshal([]byte(str(r["intent"])), &previous))
		if jsonText(previous) != intent {
			fail(409, "Esta solicitud ya creó otro viaje.")
		}
		return M{"id": r["destination"]}
	}
	source := q.One("SELECT day,zone FROM trips WHERE id=?", q.Trip)
	offset := dayOffset(str(source["day"]), day)
	id := q.CreateTrip(M{"title": title, "date": day, "timezone": source["zone"], "name": q.Member["name"]}, false)
	dest := *q
	dest.SelectTrip(id)
	for _, section := range sections {
		var items []M
		switch section {
		case "itinerary":
			q.copySchedule(id, offset)
			continue
		case "checklist":
			items = q.checklist()
		case "notes":
			items = q.visible("title,body,day,shared", "trip_notes", "all", "seq")
		case "ideas":
			items = q.visible("name,day,note,lat,lon,shared", "ideas", "all", "rowid")
		}
		for _, item := range items {
			delete(item, "assignee")
			item["day"], item["version"] = shiftDay(str(item["day"]), offset), 0
			dest.saveItem(section, key(), "save", item)
		}
	}
	q.Exec("INSERT INTO trip_duplicates VALUES(?,?,?,?,?)", append(args, intent, id)...)
	return M{"id": id}
}
func (q *Request) copySchedule(dest string, offset int) {
	groups := map[string]string{}
	for _, r := range q.Rows(`SELECT data FROM bookings WHERE trip=? UNION ALL SELECT fields FROM planned_bookings WHERE trip=? AND booking IS NULL AND discarded=0`, q.Trip, q.Trip) {
		b := readBooking(r["data"])
		f := M{}
		for _, k := range []string{"kind", "from", "to", "location", "date", "depart", "arrive", "arriveDate", "checkIn", "checkOutDate", "flightNumber", "departureTimezone", "arrivalTimezone", "trainNumber", "ship"} {
			if truth(b[k]) {
				f[k] = b[k]
			}
		}
		if g := obj(b["multiLeg"]); len(g) > 0 {
			id := str(g["id"])
			if groups[id] == "" {
				groups[id] = key()
			}
			g["id"] = groups[id]
			f["multiLeg"] = g
		}
		for _, k := range []string{"date", "arriveDate", "checkOutDate"} {
			if f[k] != nil {
				f[k] = shiftDay(str(f[k]), offset)
			}
		}
		q.Exec("INSERT INTO planned_bookings(trip,id,fields) VALUES(?,?,?)", dest, key(), jsonText(storedBooking(f)))
	}
}
func (q *Request) resolvePlan(id string, discard bool) M {
	q.Writer()
	r := q.One("SELECT * FROM planned_bookings WHERE trip=? AND id=?", q.Trip, id)
	if r == nil {
		fail(404, "Tramo previsto no disponible.")
	}
	if discard {
		if q.Member["role"] != "reviewer" {
			fail(403, "Necesitas permiso de revisión para quitar el tramo.")
		}
		if truth(r["booking"]) {
			fail(409, "Otra persona ya ha confirmado esta reserva.")
		}
		q.Exec("UPDATE planned_bookings SET discarded=1 WHERE trip=? AND id=?", q.Trip, id)
		return M{}
	}
	if truth(r["discarded"]) {
		fail(409, "El tramo ya se ha quitado del plan.")
	}
	sha := digest(archiveJSON(q.Data))
	if truth(r["booking"]) {
		if r["confirmed_by"] != q.Member["id"] || r["confirmation_sha"] != sha {
			fail(409, "Este tramo ya se confirmó. Revisa la reserva guardada.")
		}
		return M{"id": r["booking"]}
	}
	group, _ := decode(r["fields"])["multiLeg"].(M)
	booking := q.CreateBooking(q.Data, "copy", nil, group, true)
	q.Exec("UPDATE planned_bookings SET booking=?,confirmed_by=?,confirmation_sha=? WHERE trip=? AND id=?", booking, q.Member["id"], sha, q.Trip, id)
	return M{"id": booking}
}
func (q *Request) saveTemplate(id string) M {
	name := field(q.Data, "name", 160, true)
	ids := arr(q.Data["items"])
	seen := map[string]bool{}
	const msg = "Selecciona de 1 a 200 preparativos para la plantilla."
	if len(ids) == 0 || len(ids) > 200 || !itemID.MatchString(id) {
		fail(400, msg)
	}
	for _, raw := range ids {
		s, _ := raw.(string)
		if !itemID.MatchString(s) {
			fail(400, msg)
		}
		if seen[s] {
			fail(400, "Hay preparativos repetidos.")
		}
		seen[s] = true
	}
	intent := digest(importIdentity([]any{q.Trip, name, ids}))
	if old := q.One("SELECT intent,deleted FROM checklist_templates WHERE principal=? AND id=?", q.Session, id); old != nil {
		if truth(old["deleted"]) || old["intent"] != intent {
			fail(409, "La solicitud ya corresponde a otra plantilla.")
		}
		return M{"id": id}
	}
	start := str(q.One("SELECT day FROM trips WHERE id=?", q.Trip)["day"])
	tasks := map[string]M{}
	for _, r := range q.checklist() {
		tasks[str(r["id"])] = r
	}
	items := []M{}
	for _, raw := range ids {
		t := tasks[str(raw)]
		if t == nil {
			fail(404, "Algún preparativo ya no está disponible.")
		}
		var offset any
		if truth(t["day"]) {
			offset = dayOffset(start, str(t["day"]))
		}
		items = append(items, M{"name": t["name"], "kind": t["kind"], "shared": t["shared"], "offset": offset})
	}
	q.Exec("INSERT INTO checklist_templates(principal,id,name,intent,items) VALUES(?,?,?,?,?)", q.Session, id, name, intent, jsonText(items))
	q.Exec("INSERT INTO checklist_template_uses VALUES(?,?,?)", q.Trip, q.Session, id)
	return M{"id": id}
}
func (q *Request) useTemplate(id, action string) M {
	row := q.One("SELECT name,items,deleted FROM checklist_templates WHERE principal=? AND id=?", q.Session, id)
	if row == nil || truth(row["deleted"]) && action != "remove" {
		fail(404, "Plantilla no disponible.")
	}
	if action == "remove" {
		q.Exec("UPDATE checklist_templates SET name='',items='[]',deleted=1 WHERE principal=? AND id=?", q.Session, id)
		return M{}
	}
	start := str(q.One("SELECT day FROM trips WHERE id=?", q.Trip)["day"])
	var items []M
	check(json.Unmarshal([]byte(str(row["items"])), &items))
	for _, item := range items {
		item["day"] = ""
		if item["offset"] != nil {
			item["day"] = shiftDay(start, num(item["offset"]))
		}
	}
	applied := q.One("SELECT 1 FROM checklist_template_uses WHERE trip=? AND principal=? AND template=?", q.Trip, q.Session, id) != nil
	if action == "preview" {
		return M{"name": row["name"], "applied": applied, "items": items}
	}
	q.Writer()
	if !applied {
		for _, item := range items {
			item["version"] = 0
			q.saveItem("checklist", key(), "save", item)
		}
		q.Exec("INSERT INTO checklist_template_uses VALUES(?,?,?)", q.Trip, q.Session, id)
	}
	return M{"count": len(items), "applied": true}
}

// Keep request fingerprints stable for an in-flight confirmation across upgrades.
func archiveJSON(value any) string {
	switch v := value.(type) {
	case M:
		var parts []string
		for _, k := range slices.Sorted(maps.Keys(v)) {
			parts = append(parts, bookingASCII(k)+": "+archiveJSON(v[k]))
		}
		return "{" + strings.Join(parts, ", ") + "}"
	case []any:
		var parts []string
		for _, x := range v {
			parts = append(parts, archiveJSON(x))
		}
		return "[" + strings.Join(parts, ", ") + "]"
	default:
		return bookingASCII(v)
	}
}
