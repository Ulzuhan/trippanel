package domain

import (
	_ "embed"
	"fmt"
	"regexp"
	"strings"
)

func copyOwner(trip, member any) string {
	return digest(fmt.Sprintf("[%s, %s]", jsonText(trip), jsonText(member)))
}

// The viewer can forget revoked trips and tickets before the user unlocks
// the agenda. Do not expose member identifiers or ticket names here.
func (q *Request) deviceTrips() M {
	versions := M{}
	for _, r := range q.Rows(`SELECT m.trip, m.id, coalesce(a.documents, 0) AS epoch
		FROM members m LEFT JOIN member_access a ON a.trip=m.trip AND a.member=m.id
		WHERE m.session=?`, q.Session) {
		versions[copyOwner(r["trip"], r["id"])] = num(r["epoch"])
	}
	return versions
}

func (q *Request) Trips() []M {
	trips := q.Rows(`SELECT t.id,t.title,t.day AS date,t.zone AS timezone,t.owner=m.id AS owner,m.role FROM trips t JOIN members m ON m.trip=t.id WHERE m.session=? ORDER BY t.rowid DESC`, q.Session)
	for _, r := range trips {
		r["owner"] = truth(r["owner"])
	}
	return trips
}
func (q *Request) SelectTrip(id string) {
	q.Trip = id
	q.Member = q.One("SELECT * FROM members WHERE trip=? AND session=?", id, q.Session)
	if q.Member == nil {
		fail(404, "Viaje no disponible.")
	}
}
func checkedDate(day, zone string) string {
	const msg = "Comprueba la fecha y la zona horaria."
	if bookingZone(zone) == nil {
		fail(400, msg)
	}
	return bookingDay(day, msg)
}
func (q *Request) CreateTrip(d M, example bool) string {
	id := key()
	var title, day, zone, owner string
	people := []M{}
	if example {
		title, day, zone, owner = "Filipinas", str(demo["date"]), str(demo["timezone"]), "alex"
		for _, x := range arr(demo["members"]) {
			m := obj(x)
			name := str(m["id"])
			people = append(people, M{"id": name, "role": m["role"], "name": strings.ToUpper(name[:1]) + name[1:]})
		}
	} else {
		title = field(d, "title", 160, true)
		zone = field(d, "timezone", 160, true)
		day = checkedDate(field(d, "date", 160, true), zone)
		owner = key()
		people = append(people, M{"id": owner, "name": field(d, "name", 160, true), "role": "reviewer"})
	}
	q.Exec("INSERT INTO trips VALUES(?,?,?,?,?,?,NULL)", id, title, day, zone, example, owner)
	for _, m := range people {
		var sid any
		if m["id"] == owner {
			sid = q.Session
		}
		q.Exec("INSERT INTO members VALUES(?,?,?,?,?,NULL)", id, m["id"], m["name"], m["role"], sid)
	}
	if example {
		target := *q
		target.SelectTrip(id)
		for _, x := range arr(demo["bookings"]) {
			b := decode(jsonText(x))
			var content []byte
			if file := str(obj(b["private"])["attachment"]); file != "" {
				content = resource("fixtures/" + file)
			}
			target.InsertBooking(b, day, content)
		}
	}
	return id
}
func (q *Request) Invite() M {
	q.Owner()
	d := q.Data
	person, token := field(d, "member", 160, false), key()
	if person != "" {
		if _, provided := d["version"]; provided {
			q.checkedAccess(person)
		}
		result := q.Exec(`UPDATE members SET invite=? WHERE trip=? AND id=? AND session IS NULL
            AND NOT EXISTS(SELECT 1 FROM member_access WHERE trip=members.trip AND member=members.id AND former IS NOT NULL)`, digest(token), q.Trip, person)
		if n, _ := result.RowsAffected(); n != 1 {
			fail(409, "Esa persona ya se ha unido o no pertenece al viaje.")
		}
	} else {
		name, role := field(d, "name", 160, true), field(d, "role", 160, false)
		if role != "viewer" && role != "contributor" && role != "reviewer" {
			fail(400, "Rol no válido.")
		}
		q.Exec("INSERT INTO members VALUES(?,?,?,?,NULL,?)", q.Trip, key(), name, role, digest(token))
	}
	return M{"token": token}
}
func (q *Request) settings() M {
	info := q.One("SELECT * FROM trips WHERE id=?", q.Trip)
	if info["owner"] != q.Member["id"] {
		fail(403, "Solo quien creó el viaje puede cambiar sus datos.")
	}
	if truth(info["demo"]) {
		fail(409, "El viaje de ejemplo no se puede editar.")
	}
	get := func(name, column string) string {
		if v := field(q.Data, name, 160, false); v != "" {
			return v
		}
		return str(info[column])
	}
	title, zone := get("title", "title"), get("timezone", "zone")
	day := checkedDate(get("date", "day"), zone)
	if zone != info["zone"] {
		for _, t := range []string{"bookings", "planned_bookings", "changes", "ideas", "imports", "import_batches", "pasted_sources"} {
			if q.One("SELECT 1 FROM "+t+" WHERE trip=? LIMIT 1", q.Trip) != nil {
				fail(409, "La zona horaria solo se puede cambiar antes de añadir reservas, ideas o importaciones: cambiarla movería sus horas.")
			}
		}
	}
	q.Exec("UPDATE trips SET title=?,day=?,zone=? WHERE id=?", title, day, zone, q.Trip)
	return M{"title": title, "date": day, "timezone": zone}
}

//go:embed tables.txt
var tripTables string

func (q *Request) deleteTrip() M {
	t := q.Trip
	info := q.One("SELECT * FROM trips WHERE id=?", t)
	if info["owner"] != q.Member["id"] {
		fail(403, "Solo quien creó el viaje puede borrarlo.")
	}
	if field(q.Data, "title", 160, false) != info["title"] {
		fail(400, "Escribe el nombre exacto del viaje para borrarlo.")
	}
	grants := q.Rows("SELECT * FROM assistant_credentials WHERE trip=? AND sealed IS NOT NULL", t)
	q.Exec("PRAGMA defer_foreign_keys=ON")
	q.Exec("DELETE FROM login_attempts WHERE state IN (SELECT state FROM assistant_authorizations WHERE trip=?)", t)
	q.Exec("DELETE FROM trip_duplicates WHERE source=? OR destination=?", t, t)
	for _, table := range strings.Fields(tripTables) {
		q.Exec("DELETE FROM "+table+" WHERE trip=?", t)
	}
	q.Exec("DELETE FROM trips WHERE id=?", t)
	q.Exec("DELETE FROM wallet_files WHERE NOT EXISTS (SELECT 1 FROM booking_wallets WHERE apple=wallet_files.sha)")
	if !q.MCP {
		q.Reopen(func() { q.App.Auth.CloseGrants(grants) })
	}
	return M{}
}
func (q *Request) pageNumber() int {
	query := q.R.URL.RawQuery
	if query == "" {
		return 1
	}
	if !regexp.MustCompile(`^page=[1-9][0-9]{0,7}$`).MatchString(query) {
		fail(400, "Página no válida.")
	}
	return num(query[5:])
}
func (q *Request) PendingImports(page int) ([]M, bool) {
	if q.Member["role"] == "viewer" {
		return []M{}, false
	}
	limit, offset := -1, 0
	if page > 0 {
		limit, offset = 26, (page-1)*25
	}
	rows := q.Rows(`SELECT id,ext,created,label FROM (
 SELECT id,ext,created,rowid AS seq,NULL AS label FROM imports
 WHERE trip=? AND member=? AND booking IS NULL AND created>=unixepoch()-86400
 UNION ALL SELECT p.id,coalesce(m.format,'paste'),p.created,p.rowid,m.label FROM pasted_sources p
 LEFT JOIN migration_fields m ON m.source=p.id
 WHERE p.trip=? AND p.member=? AND p.booking IS NULL AND p.created>=unixepoch()-86400
 ) ORDER BY created DESC,seq DESC,id LIMIT ? OFFSET ?`, q.Trip, q.Member["id"], q.Trip, q.Member["id"], limit, offset)
	if page > 0 && len(rows) > 25 {
		return rows[:25], true
	}
	return rows, false
}
func (q *Request) TripView() M {
	info := q.One("SELECT * FROM trips WHERE id=?", q.Trip)
	if info == nil {
		fail(404, "Viaje no disponible.")
	}
	v := M{"id": q.Trip, "title": info["title"], "date": info["day"], "timezone": info["zone"]}
	if q.Member == nil {
		q.BookingView(v)
		return v
	}
	me := q.Member["id"]
	v["me"], v["owner"], v["demo"], v["share"] = me, me == info["owner"], truth(info["demo"]), nil
	if me == info["owner"] {
		v["share"] = info["share"]
	}
	v["members"] = q.tripMembers(me == info["owner"])
	v["documentVersion"] = q.documentVersion()
	q.BookingView(v)
	first := q.R != nil && q.R.URL.Query().Get("drafts") == "first"
	imports, more := q.PendingImports(num(first))
	v["imports"] = imports
	if first {
		v["moreImports"] = more
		if q.Member["role"] != "viewer" {
			messages := q.Rows(`SELECT id,state,received FROM mail_receipts WHERE trip=? AND member=? AND state IN ('review','ambiguous') ORDER BY rowid DESC LIMIT 6`, q.Trip, me)
			v["pendingMail"], v["moreMail"] = messages[:min(5, len(messages))], len(messages) > 5
		}
	}
	if truth(info["demo"]) {
		clock := str(info["day"]) + "T08:00"
		var next any
		for _, m := range arr(demo["messages"]) {
			msg := obj(m)
			if q.One("SELECT 1 FROM changes WHERE trip=? AND id=?", q.Trip, msg["id"]) != nil {
				clock = max(clock, str(msg["receivedAt"])[:16])
			} else if next == nil {
				next = msg["id"]
			}
		}
		v["demoClock"] = clock
		if v["owner"] == true {
			v["nextMessage"] = next
		}
	}
	planned := []M{}
	for _, r := range q.Rows("SELECT id,fields FROM planned_bookings WHERE trip=? AND booking IS NULL AND discarded=0 ORDER BY rowid", q.Trip) {
		b := readBooking(r["fields"])
		b["id"] = r["id"]
		planned = append(planned, b)
	}
	addPortCalls(planned)
	v["planned"], v["checklist"] = planned, q.checklist()
	owner := copyOwner(q.Trip, me)
	snapshot := []any{owner, v["title"], v["date"], v["timezone"], v["bookings"], v["planned"], v["checklist"], v["connections"], v["places"]}
	v["offlineCopy"] = M{"owner": owner, "version": digest(jsonText(snapshot))}
	v["ideas"], v["costs"], v["streetMap"], v["routingAvailable"], v["channels"] = q.ideas(), q.costs("all"), q.App.Tiles, routingAvailable(), q.Channels()
	return v
}
