package domain

import "reflect"

func (q *Request) ideas() []M {
	return q.Rows(`SELECT i.id,i.owner,i.name,i.day,i.note,i.lat,i.lon,i.shared,i.version,
 COUNT(CASE WHEN v.choice='yes' THEN 1 END) AS votesYes,
 COUNT(CASE WHEN v.choice='no' THEN 1 END) AS votesNo,
 MAX(CASE WHEN v.member=? THEN v.choice END) AS myVote
 FROM ideas i LEFT JOIN idea_votes v ON v.trip=i.trip AND v.idea=i.id
 WHERE i.trip=? AND i.deleted=0 AND (i.shared=1 OR i.owner=?)
 GROUP BY i.trip,i.id ORDER BY i.day,i.rowid`, q.Member["id"], q.Trip, q.Member["id"])
}
func (q *Request) ideaRoute() M {
	q.Writer()
	a := q.Action
	if len(a) == 2 {
		if a[1] == "review" || a[1] == "apply" {
			return q.reconcileIdea(a[1] == "apply")
		}
		return q.saveItem("ideas", a[1], "save", q.Data)
	}
	if len(a) == 3 {
		if a[2] == "remove" {
			return q.saveItem("ideas", a[1], "remove", q.Data)
		}
		if a[2] == "vote" {
			return q.vote(a[1])
		}
	}
	fail(404, "Ruta desconocida.")
	return nil
}
func (q *Request) vote(id string) M {
	r := q.One("SELECT version FROM ideas WHERE trip=? AND id=? AND shared=1 AND deleted=0", q.Trip, id)
	if r == nil {
		fail(404, "Idea compartida no disponible.")
	}
	if num(r["version"]) != version(q.Data) {
		fail(409, "La idea ha cambiado. Lee el plan antes de volver a votar.")
	}
	for _, k := range []string{"previous", "choice"} {
		if v, ok := q.Data[k]; !ok || v != nil && v != "yes" && v != "no" {
			fail(400, "Selecciona Me apunto, Paso o Sin votar.")
		}
	}
	args := []any{q.Trip, id, q.Member["id"]}
	old := q.One("SELECT choice FROM idea_votes WHERE trip=? AND idea=? AND member=?", args...)["choice"]
	choice := q.Data["choice"]
	if old != choice {
		if q.Data["previous"] != old {
			fail(409, "Tu voto ha cambiado en otra sesión. Revisa la selección actual.")
		}
		if choice == nil {
			q.Exec("DELETE FROM idea_votes WHERE trip=? AND idea=? AND member=?", args...)
		} else {
			q.Exec("INSERT INTO idea_votes(trip,idea,member,choice) VALUES(?,?,?,?) ON CONFLICT(trip,idea,member) DO UPDATE SET choice=excluded.choice", append(args, choice)...)
		}
	}
	return M{"choice": choice}
}
func normalizeIdea(v any) M {
	fields, ok := v.(M)
	if !ok {
		fail(400, "Campos de idea no válidos.")
	}
	out := M{}
	for k, x := range fields {
		switch k {
		case "point":
			out[k] = nil
			if x != nil {
				pt := arr(x)
				if len(pt) != 2 || pt[0] == nil || pt[1] == nil {
					fail(400, "Indica ambas coordenadas.")
				}
				lat, lon := coordinates(M{"lat": pt[0], "lon": pt[1]})
				out[k] = []any{lat, lon}
			}
		case "day":
			out[k] = bookingDay(field(fields, k, 160, true), "Comprueba el día de la idea.")
		case "name":
			out[k] = field(fields, k, 160, true)
		case "note":
			out[k] = field(fields, k, 1000, false)
		default:
			fail(400, "Campos de idea no válidos.")
		}
	}
	return out
}
func (q *Request) reconcileIdea(apply bool) M {
	d := q.Data
	p := obj(d["patch"])
	id, _ := p["id"].(string)
	if len(p) != 7 || p["format"] != "trippanel-idea-v1" || p["trip"] != q.Trip || p["member"] != q.Member["id"] || !itemID.MatchString(id) {
		fail(400, "Selecciona un cambio de idea de este viaje y perfil.")
	}
	original := version(p)
	fresh := original == 0
	base, edits := normalizeIdea(p["base"]), normalizeIdea(p["edits"])
	valid := len(edits) > 0
	if fresh {
		valid = valid && len(base) == 0 && edits["name"] != nil && edits["day"] != nil
	} else {
		valid = valid && len(base) == len(edits)
		for k := range edits {
			_, ok := base[k]
			valid = valid && ok
		}
	}
	if !valid {
		fail(400, "El archivo debe contener los cambios de una idea.")
	}
	r := q.One("SELECT * FROM ideas WHERE trip=? AND id=?", q.Trip, id)
	if r != nil && (r["owner"] != q.Member["id"] || truth(r["deleted"])) || r == nil && !fresh {
		fail(404, "Idea no disponible para este perfil.")
	}
	current := M{"name": str(r["name"]), "day": str(r["day"]), "note": str(r["note"]), "point": nil}
	if r["lat"] != nil {
		current["point"] = []any{r["lat"], r["lon"]}
	}
	rev := num(r["version"])
	shared := truth(r["shared"])
	if original > rev {
		fail(409, "La copia es posterior a la versión del viaje. Revisa el estado de la idea.")
	}
	changes := []M{}
	for _, k := range []string{"name", "day", "note", "point"} {
		value, ok := edits[k]
		if !ok || reflect.DeepEqual(value, current[k]) {
			continue
		}
		if fresh && r != nil {
			fail(409, "Esta idea ya se creó y cambió. Descarga una copia actual para editarla.")
		}
		if !fresh && reflect.DeepEqual(value, base[k]) {
			continue
		}
		changes = append(changes, M{"field": k, "current": current[k], "edited": value, "conflict": !fresh && !reflect.DeepEqual(current[k], base[k])})
	}
	if !apply {
		name := current["name"]
		if name == "" {
			name = edits["name"]
		}
		return M{"name": name, "new": r == nil, "shared": shared, "version": rev, "changes": changes}
	}
	reviewed := num(d["reviewVersion"])
	if !bookingInteger(d["reviewVersion"]) || reviewed < 0 || reviewed > rev {
		fail(400, "Indica la versión revisada.")
	}
	if len(changes) == 0 {
		return M{"id": id, "version": rev}
	}
	if reviewed != rev {
		fail(409, "La idea cambió durante la revisión. Compara otra vez los valores.")
	}
	const msg = "Elige el valor que quieres conservar para cada conflicto."
	choices := obj(d["choices"])
	count := 0
	if _, exists := d["choices"]; exists {
		if _, ok := d["choices"].(M); !ok {
			fail(400, msg)
		}
	}
	for _, c := range changes {
		k := str(c["field"])
		if truth(c["conflict"]) {
			count++
			if choices[k] == "trip" {
				continue
			}
			if choices[k] != "file" {
				fail(400, msg)
			}
		}
		current[k] = c["edited"]
	}
	if count != len(choices) {
		fail(400, msg)
	}
	current["lat"], current["lon"] = nil, nil
	if pt := arr(current["point"]); len(pt) == 2 {
		current["lat"], current["lon"] = pt[0], pt[1]
	}
	current["shared"], current["version"] = shared, rev
	return q.saveItem("ideas", id, "save", current)
}
