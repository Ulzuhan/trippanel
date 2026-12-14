package domain

import (
	"fmt"
	"math/big"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

var itemID = regexp.MustCompile(`^[A-Za-z0-9_-]{16,64}$`)

const visibleWhere = " WHERE trip=? AND deleted=0 AND (owner=? OR shared=1)"

func (q *Request) visible(columns, table, scope, order string) []M {
	query := "SELECT " + columns + " FROM " + table + visibleWhere
	args := []any{q.Trip, q.Member["id"]}
	if scope != "all" {
		query += " AND shared=?"
		args = append(args, scope == "shared")
	}
	rows := q.Rows(query+" ORDER BY "+order, args...)
	for _, m := range rows {
		m["shared"] = truth(m["shared"])
	}
	return rows
}
func (q *Request) checklist() []M {
	rows := q.visible("id,owner,kind,name,day,shared,assignee,done,version", "checklist", "all", "done,day='',day,rowid")
	for _, r := range rows {
		r["done"] = truth(r["done"])
	}
	return rows
}
func (q *Request) notes(id string) M {
	params := q.R.URL.Query()
	sql := "SELECT id,owner,title,day,shared,version"
	if id != "" {
		sql += ",body"
	}
	sql += " FROM trip_notes" + visibleWhere
	args := []any{q.Trip, q.Member["id"]}
	if id != "" {
		sql += " AND id=?"
		args = append(args, id)
	} else {
		if day := params.Get("day"); day != "" {
			sql += " AND day=?"
			args = append(args, day)
		}
		if before := params.Get("before"); before != "" {
			if !itemID.MatchString(before) {
				fail(400, "Página de notas no válida.")
			}
			sql += " AND seq < (SELECT seq FROM trip_notes WHERE trip=? AND id=?)"
			args = append(args, q.Trip, before)
		}
		sql += " ORDER BY seq DESC LIMIT 26"
	}
	rows := q.Rows(sql, args...)
	for _, n := range rows {
		n["shared"] = truth(n["shared"])
	}
	if id != "" {
		if len(rows) == 0 {
			fail(404, "Nota no disponible.")
		}
		return rows[0]
	}
	var next any
	if len(rows) > 25 {
		next = rows[24]["id"]
		rows = rows[:25]
	}
	return M{"items": rows, "next": next}
}

var unitsPattern = regexp.MustCompile(`^-?[0-9]{1,14}([.,][0-9]{1,4})?$`)
var currencyDigits = obj(decode(resource("web/currencies.json"))["digits"])

func (q *Request) parseAmount(v any, digits int) int64 {
	text, ok := v.(string)
	text = strings.TrimSpace(text)
	if !ok || !unitsPattern.MatchString(text) {
		fail(400, "Introduce el importe con coma o punto decimal y sin separador de miles.")
	}
	whole, fraction, _ := strings.Cut(strings.TrimPrefix(strings.ReplaceAll(text, ",", "."), "-"), ".")
	fraction = (fraction + "0000")[:4]
	if digits < 0 || digits > 4 || strings.Trim(fraction[digits:], "0") != "" {
		fail(400, strings.ReplaceAll(q.t("La moneda seleccionada admite {digits} decimales."), "{digits}", str(digits)))
	}
	n := int64(num(whole))*10000 + int64(num(fraction))
	if strings.HasPrefix(text, "-") {
		return -n
	}
	return n
}
func amount(units *big.Int, digits int) string {
	s := new(big.Int).Abs(units).String()
	if len(s) < 5 {
		s = strings.Repeat("0", 5-len(s)) + s
	}
	n := len(s) - 4
	if digits > 0 {
		s = s[:n] + "." + s[n:n+min(digits, 4)]
	} else {
		s = s[:n]
	}
	if units.Sign() < 0 {
		return "-" + s
	}
	return s
}
func (q *Request) costs(scope string) M {
	entries := q.visible("id,owner,name,day,booking,currency,units,digits,shared,version", "costs", scope, "day,rowid")
	totals := M{}
	for _, group := range []string{"personal", "shared"} {
		sums, precision := map[string]*big.Int{}, map[string]int{}
		for _, e := range entries {
			if e["shared"] != (group == "shared") {
				continue
			}
			code, n := str(e["currency"]), num(e["digits"])
			units := big.NewInt(int64(num(e["units"])))
			e["amount"] = amount(units, n)
			delete(e, "units")
			delete(e, "digits")
			if sums[code] == nil {
				sums[code] = new(big.Int)
			}
			sums[code].Add(sums[code], units)
			precision[code] = max(precision[code], n)
		}
		formatted := M{}
		for code, sum := range sums {
			formatted[code] = amount(sum, precision[code])
		}
		totals[group] = formatted
	}
	return M{"entries": entries, "totals": totals}
}
func (q *Request) organize() M {
	a := q.Action
	if !q.Write && a[0] == "notes" && len(a) <= 2 {
		if len(a) == 2 {
			return q.notes(a[1])
		}
		return q.notes("")
	}
	if q.Write && len(a) >= 2 && len(a) <= 3 {
		q.Writer()
		action := "save"
		if len(a) == 3 {
			action = a[2]
		}
		if a[0] == "checklist" {
			if action == "save" && (a[1] == "review" || a[1] == "reconcile") {
				return q.reconcileTasks(a[1] == "review")
			}
			if action == "status" {
				return q.taskStatus(a[1], q.Data, false, false)
			}
		}
		if action == "save" || action == "remove" || a[0] == "notes" && action == "text" {
			return q.saveItem(a[0], a[1], action, q.Data)
		}
	}
	fail(404, "Ruta desconocida.")
	return nil
}
func (q *Request) taskStatus(id string, d M, preview, batch bool) M {
	if !itemID.MatchString(id) {
		fail(400, "Identificador de preparativo no válido.")
	}
	expected := version(d)
	done, ok := d["done"].(bool)
	if !ok {
		fail(400, "Indica si el preparativo está listo.")
	}
	r := q.One("SELECT done,version FROM checklist"+visibleWhere+" AND id=?", q.Trip, q.Member["id"], id)
	current := num(r["version"])
	status := "pending"
	switch {
	case r == nil:
		if !batch {
			fail(404, "Preparativo no disponible.")
		}
		status = "unavailable"
	case expected <= current && done == truth(r["done"]):
		status = "unchanged"
	case expected != current:
		if !batch {
			fail(409, "El preparativo ha cambiado. Revisa la versión actual.")
		}
		status = "conflict"
	case !preview:
		q.Exec("UPDATE checklist SET done=?,version=version+1 WHERE trip=? AND id=?", done, q.Trip, id)
		current++
		status = "applied"
	}
	if batch {
		return M{"id": id, "status": status}
	}
	return M{"version": current, "status": status}
}
func (q *Request) reconcileTasks(preview bool) M {
	d := q.Data
	if d["format"] != "trippanel-checklist-v1" || d["trip"] != q.Trip || d["member"] != q.Member["id"] {
		fail(400, "El archivo debe pertenecer a este viaje y a tu perfil.")
	}
	items := arr(d["items"])
	if len(items) == 0 {
		fail(400, "El archivo no contiene cambios de preparativos.")
	}
	seen := map[string]bool{}
	res := []M{}
	for _, raw := range items {
		item := obj(raw)
		id, _ := item["id"].(string)
		if _, ok := item["done"].(bool); !ok || !itemID.MatchString(id) || seen[id] {
			fail(400, "El archivo contiene un cambio de preparativo no válido.")
		}
		seen[id] = true
		res = append(res, q.taskStatus(id, item, preview, true))
	}
	return M{"items": res}
}

type itemSpec struct{ table, invalid, missing, deleted, conflict, erase string }

var itemTypes = map[string]itemSpec{
	"notes":     {"trip_notes", "Identificador de nota no válido.", "Nota no disponible.", "La nota se ha eliminado.", "La nota ha cambiado. Revisa el texto actual antes de guardar.", "title='',body='',day='',shared=0"},
	"ideas":     {"ideas", "Identificador de idea no válido.", "Idea no disponible.", "La idea ya se ha eliminado.", "La idea ha cambiado. Vuelve a abrirla.", "name='',note='',lat=NULL,lon=NULL"},
	"costs":     {"costs", "Identificador de coste no válido.", "Coste no disponible.", "Este coste ya se ha eliminado.", "El coste ha cambiado. Revisa la versión actual.", "name='',booking=NULL,units=0,shared=0"},
	"checklist": {"checklist", "Identificador de preparativo no válido.", "Preparativo no disponible.", "Este preparativo se ha eliminado.", "El preparativo ha cambiado. Revisa la versión actual.", "name='',day='',assignee=NULL,shared=0"},
}

// Each edit is scoped to its creator. Retried edits can return the existing
// version. A tombstone prevents a stale offline copy from recreating a record.
func (q *Request) saveItem(kind, id, action string, d M) M {
	q.Writer()
	spec := itemTypes[kind]
	if !itemID.MatchString(id) {
		fail(400, spec.invalid)
	}
	expected := version(d)
	remove := action == "remove"
	row := q.One("SELECT * FROM "+spec.table+" WHERE trip=? AND id=?", q.Trip, id)
	if row != nil && row["owner"] != q.Member["id"] || row == nil && action != "save" {
		fail(404, spec.missing)
	}
	current := num(row["version"])
	result := func(v int) M {
		if kind == "ideas" {
			if remove {
				return M{}
			}
			return M{"id": id, "version": v}
		}
		return M{"version": v}
	}
	if truth(row["deleted"]) {
		if remove {
			return result(current)
		}
		fail(409, spec.deleted)
	}
	var values M
	if !remove {
		values = q.itemFields(kind, action, d, row)
		same := row != nil && (expected <= current || kind == "ideas")
		for k, v := range values {
			if v != row[k] {
				same = false
			}
		}
		if same {
			return result(current)
		}
	}
	if expected != current {
		fail(409, spec.conflict)
	}
	if remove {
		q.Exec("UPDATE "+spec.table+" SET "+spec.erase+",deleted=1,version=version+1 WHERE trip=? AND id=?", q.Trip, id)
	} else {
		// All identifiers here come from the closed field sets in itemFields.
		keys := []string{}
		for k := range values {
			keys = append(keys, k)
		}
		slices.Sort(keys)
		args := []any{q.Trip, id, q.Member["id"], current + 1}
		updates := []string{"version=excluded.version"}
		for _, k := range keys {
			args = append(args, values[k])
			updates = append(updates, k+"=excluded."+k)
		}
		sql := fmt.Sprintf("INSERT INTO %s(trip,id,owner,version,%s) VALUES(?%s) ON CONFLICT(trip,id) DO UPDATE SET %s", spec.table, strings.Join(keys, ","), strings.Repeat(",?", len(args)-1), strings.Join(updates, ","))
		q.Exec(sql, args...)
	}
	return result(current + 1)
}
func (q *Request) itemFields(kind, action string, d, row M) M {
	flag := func(errMsg string) int64 {
		v, ok := d["shared"].(bool)
		if !ok {
			fail(400, errMsg)
		}
		return int64(num(v))
	}
	optional := func(name string) any {
		if d[name] != nil {
			if s := field(d, name, 160, false); s != "" {
				return s
			}
		}
		return nil
	}
	day := func(msg string, required bool) string {
		v := field(d, "day", 160, required)
		if v == "" {
			return ""
		}
		return bookingDay(v, msg)
	}
	if kind == "notes" {
		b, ok := d["body"].(string)
		if !ok || strings.TrimSpace(b) == "" || utf8.RuneCountInString(b) > 8000 || strings.IndexFunc(b, func(r rune) bool { return r < 32 && r != '\t' && r != '\n' && r != '\r' || r >= 127 && r <= 159 }) >= 0 {
			fail(400, "Escribe una nota de hasta 8.000 caracteres.")
		}
		b = strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(b)
		if action == "text" {
			return M{"body": b, "title": row["title"], "day": row["day"], "shared": row["shared"]}
		}
		return M{"body": b, "title": field(d, "title", 160, true), "day": day("Comprueba la fecha de la nota.", false), "shared": flag("Indica quién puede ver la nota.")}
	}
	name := field(d, "name", 160, true)
	switch kind {
	case "costs":
		date := day("Comprueba la fecha del coste.", true)
		code := strings.ToUpper(field(d, "currency", 160, true))
		digits := currencyDigits[code]
		if row["currency"] == code {
			digits = row["digits"]
		}
		if digits == nil {
			fail(400, "Selecciona una moneda del catálogo.")
		}
		units := q.parseAmount(d["amount"], num(digits))
		shared := flag("Indica si el coste es personal o compartido.")
		booking := optional("booking")
		if booking != nil && q.One("SELECT 1 FROM bookings WHERE trip=? AND id=?", q.Trip, booking) == nil {
			fail(404, "Reserva no disponible.")
		}
		return M{"name": name, "day": date, "booking": booking, "currency": code, "digits": int64(num(digits)), "units": units, "shared": shared}
	case "checklist":
		k := field(d, "kind", 160, true)
		shared := flag("Comprueba la lista y su visibilidad.")
		if k != "task" && k != "packing" {
			fail(400, "Comprueba la lista y su visibilidad.")
		}
		assignee := optional("assignee")
		if shared == 0 {
			if assignee != nil && assignee != q.Member["id"] {
				fail(400, "Para asignarlo a otra persona debes compartirlo.")
			}
			assignee = q.Member["id"]
		}
		if assignee != nil && q.One("SELECT 1 FROM members WHERE trip=? AND id=?", q.Trip, assignee) == nil {
			fail(400, "Selecciona una persona de este viaje.")
		}
		return M{"name": name, "kind": k, "assignee": assignee, "day": day("Comprueba la fecha del preparativo.", false), "shared": shared}
	case "ideas":
		lat, lon := coordinates(d)
		return M{"name": name, "day": day("Comprueba el día de la idea.", true), "note": field(d, "note", 1000, false), "lat": lat, "lon": lon, "shared": flag("Indica con quién se comparte la idea.")}
	}
	panic("unknown item type")
}
