package domain

import (
	"fmt"
	"strings"
	"sync"
	"time"
	_ "time/tzdata"
)

// Only successful IANA names are cached. Hundreds of itinerary milestones
// often share one location; loading the tzfile for every clock is unnecessary.
var bookingZones sync.Map

func bookingZone(zone string) *time.Location {
	if zone == "" || zone == "Local" || len(zone) > 160 || strings.ContainsAny(zone, ".\\") || strings.Contains(zone, "//") {
		return nil
	}
	if cached, ok := bookingZones.Load(zone); ok {
		return cached.(*time.Location)
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		return nil
	}
	bookingZones.Store(zone, loc)
	return loc
}

// Local itinerary times don't carry an offset. Reject gaps and both occurrences
// of a repeated civil time, including transitions smaller than an hour.
func localInstant(day, clock, zone string) *time.Time {
	loc := bookingZone(zone)
	if loc == nil {
		return nil
	}
	civil, err := time.Parse("2006-01-02T15:04", day+"T"+clock)
	if err != nil || civil.Year() < 1 {
		return nil
	}
	local := time.Date(civil.Year(), civil.Month(), civil.Day(), civil.Hour(), civil.Minute(), 0, 0, loc)
	_, offset := local.Zone()
	utc := local.UTC()
	if !utc.Add(time.Duration(offset)*time.Second).Equal(civil) || utc.Year() < 1 || utc.Year() > 9999 {
		return nil
	}
	start, end := local.ZoneBounds()
	for _, transition := range []time.Time{start.Add(-time.Second), end} {
		_, other := transition.Zone()
		if other != offset {
			candidate := civil.Add(-time.Duration(other) * time.Second).In(loc)
			if _, actual := candidate.Zone(); actual == other {
				return nil
			}
		}
	}
	return &utc
}

func bookingDay(day, errMsg string) string {
	d, e := time.Parse(time.DateOnly, day)
	if e != nil || d.Year() < 1 {
		fail(400, errMsg)
	}
	return day
}

func scheduleDay(data M, name string, required bool) string {
	day := field(data, name, 160, required)
	if day != "" {
		bookingDay(day, "Comprueba la fecha del horario.")
	}
	return day
}
func timeField(data M, name string, required bool) string {
	v := field(data, name, 160, required)
	if v != "" {
		if _, err := time.Parse("15:04", v); err != nil || len(v) != 5 {
			fail(400, "Usa una hora válida en formato HH:MM.")
		}
	}
	return v
}
func bookingAddDay(day string, n int) string {
	d, _ := time.Parse(time.DateOnly, day)
	return d.AddDate(0, 0, n).Format(time.DateOnly)
}
func departureZone(data M) string {
	zone := field(data, "departureTimezone", 160, false)
	if zone != "" && bookingZone(zone) == nil {
		fail(400, "Comprueba la zona horaria del aeropuerto de salida.")
	}
	return zone
}
func arrivalZone(data M) string {
	zone := field(data, "arrivalTimezone", 160, false)
	if zone != "" && bookingZone(zone) == nil {
		fail(400, "Comprueba la zona horaria del aeropuerto de llegada.")
	}
	return zone
}
func (q *Request) tripZone() string {
	return str(q.One("SELECT zone FROM trips WHERE id=?", q.Trip)["zone"])
}
func bookingWhen(b M, k string) string {
	switch k {
	case "arrive":
		return pickBooking(b, "arriveDate", "date")
	case "bagDropCloses":
		return pickBooking(b, "bagDropDate", "date")
	}
	return str(b["date"])
}
func bookingInstants(bookings []M, person, zone string) M {
	result := M{}
	for _, b := range bookings {
		if !bookingIncludes(b["travelers"], person) {
			continue
		}
		moments := M{}
		for _, k := range []string{"depart", "arrive", "bagDropCloses", "checkIn"} {
			if clock := str(b[k]); clock != "" {
				moments[k] = nil
				if t := localInstant(bookingWhen(b, k), clock, zone); t != nil {
					moments[k] = t.Unix()
				}
			}
		}
		result[str(b["id"])] = moments
	}
	return result
}
func (q *Request) validateArrival(b M) {
	k := str(b["kind"])
	if k == "car" && str(b["arrive"]) == "" {
		fail(400, "Indica la hora de devolución del coche.")
	}
	if k == "cruise" && str(b["arrive"]) == "" {
		fail(400, "Indica la hora de llegada al puerto.")
	}
	if bookingVisit(k) && str(b["arrive"]) != "" && str(b["depart"]) == "" {
		fail(400, "Indica el horario de inicio.")
	}
	strict := k == "car" || k == "cruise" || bookingVisit(k)
	if strict {
		zone := q.tripZone()
		for _, f := range []string{"depart", "arrive"} {
			if clock := str(b[f]); clock != "" && localInstant(bookingWhen(b, f), clock, zone) == nil {
				fail(400, "Revisa la fecha y la hora. Deben identificar un instante inequívoco en la zona del viaje.")
			}
		}
	}
	if str(b["depart"]) == "" || str(b["arrive"]) == "" {
		return
	}
	arrival, start := bookingWhen(b, "arrive")+str(b["arrive"]), str(b["date"])+str(b["depart"])
	if strict && arrival <= start {
		fail(400, "El final debe ser posterior al inicio de la reserva.")
	}
	if arrival < start {
		fail(400, "Comprueba la fecha y la hora de llegada.")
	}
}
func checkOutDate(data M, day string) string {
	v := field(data, "checkOutDate", 160, false)
	if v != "" && bookingDay(v, "Comprueba la fecha de salida del alojamiento.") <= day {
		fail(400, "La salida del alojamiento debe ser posterior a la entrada.")
	}
	return v
}
func bagDropDate(data M, day, departure, closes string) string {
	cutoff := scheduleDay(data, "bagDropDate", false)
	if cutoff != "" && closes == "" {
		fail(400, "Indica la hora de cierre de equipaje o borra su fecha.")
	}
	if cutoff != "" && cutoff != day {
		if bookingAddDay(day, -1) != cutoff {
			fail(400, "El cierre de equipaje debe ser el día del vuelo o el anterior.")
		}
		return cutoff
	}
	if closes > departure {
		fail(400, "El equipaje debe cerrar antes de la salida. Si cierra el día anterior, indica la fecha.")
	}
	return ""
}

func (q *Request) ticketTimes(data M) M {
	tripZone := q.tripZone()
	zone := bookingZone(tripZone)
	toTripTime := func(day, clock, source, label string) time.Time {
		badDate := fmt.Sprintf("Comprueba la fecha y la zona de %s. Usa una zona como Europe/Madrid.", label)
		bookingDay(day, badDate)
		if bookingZone(source) == nil || zone == nil {
			fail(400, badDate)
		}
		utc := localInstant(day, clock, source)
		if utc == nil {
			fail(400, fmt.Sprintf("La hora de %s se repite o no existe en esa fecha y zona.", label))
		}
		local := utc.In(zone)
		if local.Year() < 1 || local.Year() > 9999 {
			fail(400, badDate)
		}
		if round := localInstant(local.Format(time.DateOnly), local.Format("15:04"), tripZone); round == nil || !round.Equal(*utc) {
			fail(400, fmt.Sprintf("La hora de %s no es inequívoca en la zona del viaje.", label))
		}
		return local
	}
	day := field(data, "date", 160, true)
	origin := field(data, "departureTimezone", 160, true)
	departure := toTripTime(day, timeField(data, "depart", true), origin, "salida")
	localDay := departure.Format(time.DateOnly)
	out := M{"date": localDay, "depart": departure.Format("15:04"), "arrive": "", "arriveDate": "", "bagDropCloses": "", "departureTimezone": origin, "arrivalTimezone": ""}
	if clock := timeField(data, "arrive", false); clock != "" {
		arrival := toTripTime(field(data, "arriveDate", 160, true), clock, field(data, "arrivalTimezone", 160, true), "llegada")
		if arrival.Before(departure) {
			fail(400, "La llegada es anterior a la salida. Comprueba la fecha y las zonas del billete.")
		}
		out["arrive"] = arrival.Format("15:04")
		out["arrivalTimezone"] = data["arrivalTimezone"]
		if arrival.Format(time.DateOnly) != localDay {
			out["arriveDate"] = arrival.Format(time.DateOnly)
		}
	}
	cutoffDay := field(data, "bagDropDate", 160, false)
	if clock := timeField(data, "bagDropCloses", false); clock != "" {
		if cutoffDay == "" {
			cutoffDay = day
		}
		cutoff := toTripTime(cutoffDay, clock, origin, "cierre de equipaje")
		if cutoff.After(departure) {
			fail(400, "El equipaje debe cerrar antes de la salida.")
		}
		out["bagDropCloses"] = cutoff.Format("15:04")
		if cutoff.Format(time.DateOnly) != localDay {
			out["bagDropDate"] = bagDropDate(M{"bagDropDate": cutoff.Format(time.DateOnly)}, localDay, str(out["depart"]), str(out["bagDropCloses"]))
		}
	} else if cutoffDay != "" {
		fail(400, "Indica la hora de cierre de equipaje o borra su fecha.")
	}
	return out
}
