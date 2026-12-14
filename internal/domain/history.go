package domain

import (
	"math"
	"regexp"
	"slices"
	"time"

	"golang.org/x/text/unicode/norm"
)

var historyYear = regexp.MustCompile(`^[0-9]{4}$`)
var historyPage = regexp.MustCompile(`^[1-9][0-9]{0,8}$`)
var historyStates = []string{"pending", "flown", "missed"}

func flightDeparted(day, clock, zone string, current time.Time) bool {
	loc := bookingZone(zone)
	if loc == nil {
		return false
	}
	today := current.In(loc).Format(time.DateOnly)
	if day != today {
		return day < today
	}
	moment := localInstant(day, clock, zone)
	return moment != nil && !moment.After(current)
}
func flightDistance(a, b, c, d float64) float64 {
	const rad = math.Pi / 180
	h := math.Pow(math.Sin((c-a)*rad/2), 2) + math.Cos(a*rad)*math.Cos(c*rad)*math.Pow(math.Sin((d-b)*rad/2), 2)
	return 12742000 * math.Asin(math.Sqrt(min(1, max(0, h))))
}

// Restrict the query to assigned, non-demo flights. The transient references
// used for redaction and the stop coordinates are never part of a history row.
const personalFlights = `SELECT t.id AS trip,t.title,b.id AS booking,b.revision,t.zone,
 json_extract(b.data,'$.date') AS day,json_extract(b.data,'$.depart') AS departure,
 json_extract(b.data,'$.from') AS origin,json_extract(b.data,'$.to') AS destination,
 json_extract(b.data,'$.flightNumber') AS number,json_extract(b.data,'$.private.locator') AS locator,
 json_extract(b.data,'$.private.groupLocator') AS groupLocator,
 coalesce(f.version,0) AS version,
 CASE WHEN f.state IN ('missed','flown') AND f.revision!=b.revision THEN 1 ELSE 0 END AS review,
 CASE WHEN f.revision=b.revision THEN f.state ELSE 'pending' END AS state,
 a.lat AS lat1,a.lon AS lon1,z.lat AS lat2,z.lon AS lon2
 FROM members m JOIN trips t ON t.id=m.trip JOIN bookings b ON b.trip=m.trip
 LEFT JOIN flight_outcomes f ON f.trip=b.trip AND f.booking=b.id AND f.principal=m.session
 LEFT JOIN booking_places a ON a.trip=b.trip AND a.booking=b.id AND a.slot='from'
 LEFT JOIN booking_places z ON z.trip=b.trip AND z.booking=b.id AND z.slot='to'
 WHERE m.session=? AND t.demo=0 AND json_extract(b.data,'$.kind')='flight'
 AND EXISTS (SELECT 1 FROM json_each(b.data,'$.travelers') WHERE value=m.id)
 AND (?='' OR json_extract(b.data,'$.date') BETWEEN ?||'-01-01' AND ?||'-12-31')
 ORDER BY day DESC, departure DESC, trip, booking`

func (q *Request) History() any {
	query := q.R.URL.Query()
	for k, values := range query {
		if len(values) != 1 || k != "year" && k != "state" && k != "page" {
			fail(400, "Filtro del historial no válido.")
		}
	}
	year, state, page := query.Get("year"), query.Get("state"), query.Get("page")
	if !query.Has("page") {
		page = "1"
	}
	if year != "" && (!historyYear.MatchString(year) || year == "0000") || state != "" && !slices.Contains(historyStates, state) || !historyPage.MatchString(page) {
		fail(400, "Comprueba el año, el estado y la página del historial.")
	}
	stats := M{"total": 0, "flown": 0, "missed": 0, "pending": 0, "km": nil, "mapped": 0}
	destinations, trips := map[string]bool{}, map[string]bool{}
	metres := 0.0
	current := time.Now()
	rows := []M{}
	for _, r := range q.Rows(personalFlights, q.Session, year, year, year) {
		if !flightDeparted(str(r["day"]), str(r["departure"]), str(r["zone"]), current) {
			continue
		}
		outcome := str(r["state"])
		stats["total"] = num(stats["total"]) + 1
		stats[outcome] = num(stats[outcome]) + 1
		if outcome == "flown" {
			trips[str(r["trip"])] = true
			destinations[norm.NFC.String(bookingFold(str(r["destination"])))] = true
			a, ok1 := r["lat1"].(float64)
			b, ok2 := r["lon1"].(float64)
			c, ok3 := r["lat2"].(float64)
			d, ok4 := r["lon2"].(float64)
			if ok1 && ok2 && ok3 && ok4 {
				metres += flightDistance(a, b, c, d)
				stats["mapped"] = num(stats["mapped"]) + 1
				stats["km"] = math.Round(metres / 1000)
			}
		}
		if state != "" && state != outcome {
			continue
		}
		row := bookingSubset(r, "trip", "title", "booking", "revision", "zone", "day", "departure", "origin", "destination", "version", "review", "state")
		row["number"] = itineraryNumber(str(r["number"]), str(r["locator"]), str(r["groupLocator"]))
		rows = append(rows, row)
	}
	stats["destinations"], stats["trips"] = len(destinations), len(trips)
	const size = 25
	pages := max(1, (len(rows)+size-1)/size)
	active := min(num(page), pages)
	return M{"stats": stats, "rows": rows[(active-1)*size : min(len(rows), active*size)], "page": active, "pages": pages, "matched": len(rows)}
}
func (q *Request) recordOutcome(id string, d M) M {
	r := q.One("SELECT b.data,b.revision,t.zone FROM bookings b JOIN trips t ON t.id=b.trip WHERE b.trip=? AND b.id=? AND t.demo=0", q.Trip, id)
	b := readBooking(r["data"])
	if b["kind"] != "flight" || !bookingIncludes(b["travelers"], str(q.Member["id"])) {
		fail(404, "Vuelo no disponible en tu historial.")
	}
	state := str(d["state"])
	if !slices.Contains(historyStates, state) || !bookingInteger(d["revision"]) || num(d["revision"]) < 0 || !bookingInteger(d["version"]) || num(d["version"]) < 0 {
		fail(400, "Comprueba el estado de este vuelo.")
	}
	if !flightDeparted(str(b["date"]), str(b["depart"]), str(r["zone"]), time.Now()) {
		fail(409, "Este vuelo aún no ha salido según su horario.")
	}
	if num(d["revision"]) != num(r["revision"]) {
		fail(409, "La reserva ha cambiado. Revisa el horario vigente.")
	}
	principal := q.Member["session"]
	mark := q.One("SELECT * FROM flight_outcomes WHERE trip=? AND booking=? AND principal=?", q.Trip, id, principal)
	v := num(mark["version"])
	if mark != nil && mark["revision"] == r["revision"] && mark["state"] == state || mark == nil && state == "pending" {
		return M{"state": state, "version": v}
	}
	if num(d["version"]) != v {
		fail(409, "El estado personal ha cambiado en otro dispositivo.")
	}
	q.Exec(`INSERT INTO flight_outcomes(trip,booking,principal,state,revision,version) VALUES(?,?,?,?,?,?)
 ON CONFLICT(trip,booking,principal) DO UPDATE SET state=excluded.state,revision=excluded.revision,version=excluded.version`, q.Trip, id, principal, state, r["revision"], v+1)
	return M{"state": state, "version": v + 1}
}
