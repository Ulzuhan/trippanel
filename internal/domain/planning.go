package domain

import (
	"cmp"
	"fmt"
	"math"
	"slices"
	"strings"
)

func coordinates(d M) (any, any) {
	if !bookingHas(d, "lat") || !bookingHas(d, "lon") {
		fail(400, "Indica latitud y longitud.")
	}
	if d["lat"] == nil && d["lon"] == nil {
		return nil, nil
	}
	convert := func(v any, bound float64) float64 {
		n, ok := v.(float64)
		if !ok && bookingInteger(v) {
			n = float64(num(v))
			ok = true
		}
		if !ok || math.IsNaN(n) || math.Abs(n) > bound {
			fail(400, "Comprueba la latitud y la longitud.")
		}
		return math.RoundToEven(n*1e6) / 1e6
	}
	return convert(d["lat"], 90), convert(d["lon"], 180)
}
func (q *Request) memberPlaces(visible map[string]M, isDemo bool) M {
	places := M{}
	for id, b := range visible {
		if b["cancelled"] == true {
			continue
		}
		slots := M{}
		if isDemo {
			for slot, v := range obj(obj(demo["places"])[id]) {
				if point := arr(v); len(point) == 2 {
					slots[slot] = M{"lat": point[0], "lon": point[1], "version": 0}
				}
			}
		}
		for _, slot := range []string{"from", "to", "location"} {
			if name := str(b[slot]); name != "" && slots[slot] == nil {
				if match := suggestedPlace(str(b["kind"]), name); match != nil {
					slots[slot] = match
				}
			}
		}
		places[id] = slots
	}
	for _, r := range q.Rows("SELECT * FROM booking_places WHERE trip=?", q.Trip) {
		if slots, ok := places[str(r["booking"])].(M); ok {
			slots[str(r["slot"])] = bookingSubset(r, "lat", "lon", "version")
		}
	}
	return places
}
func (q *Request) savePlace(id string, d M) M {
	q.Writer()
	booking := q.bookingRow(id)
	b := readBooking(booking["data"])
	if !canRead(b, str(q.Member["id"])) {
		fail(404, "Parada no disponible.")
	}
	// A stale pin must not be applied to a renamed or rescheduled leg.
	// Older clients still use the per-point version.
	if bookingHas(d, "revision") && (!bookingInteger(d["revision"]) || num(d["revision"]) != num(booking["revision"])) {
		fail(409, "Otra persona ha editado la parada. Vuelve a abrir el mapa.")
	}
	slot := field(d, "slot", 160, true)
	if bookingHas(b, "location") && slot != "location" || !bookingHas(b, "location") && slot != "from" && slot != "to" {
		fail(400, "Parada no válida para esta reserva.")
	}
	expected := version(d)
	lat, lon := coordinates(d)
	r := q.One("SELECT lat,lon,version FROM booking_places WHERE trip=? AND booking=? AND slot=?", q.Trip, id, slot)
	if r != nil && r["lat"] == lat && r["lon"] == lon {
		return M{"version": r["version"]}
	}
	if expected != num(r["version"]) {
		fail(409, "Otra persona ha editado la parada. Vuelve a abrir el mapa.")
	}
	q.Exec(`INSERT INTO booking_places VALUES(?,?,?,?,?,?) ON CONFLICT(trip,booking,slot)
 DO UPDATE SET lat=excluded.lat,lon=excluded.lon,version=excluded.version`, q.Trip, id, slot, lat, lon, expected+1)
	return M{"version": expected + 1}
}
func connectionImpact(gross int, low, high any, drop bool) string {
	switch {
	case gross < 0 && drop:
		return fmt.Sprintf("Llegas %d min después del cierre de equipaje. Revisa tus alternativas.", -gross)
	case gross < 0:
		return fmt.Sprintf("Llegas %d min después de la salida. Revisa tus alternativas.", -gross)
	case gross == 0:
		return "Sin margen para el traslado. Revisa tus alternativas."
	case low != nil && gross < num(low):
		return "Ni el traslado más rápido de la estimación llega a tiempo. Revisa tus alternativas."
	case high != nil && gross <= num(high):
		return "El traslado podría dejarte sin margen. Comprueba la ruta."
	}
	return ""
}
func bookingOrder(a, b M) int {
	return cmp.Or(strings.Compare(str(a["date"]), str(b["date"])), strings.Compare(pickBooking(a, "depart", "checkIn"), pickBooking(b, "depart", "checkIn")), strings.Compare(str(a["id"]), str(b["id"])))
}
func (q *Request) bookingConnections(bookings []M, zone string) []M {
	segments := []M{}
	counts := map[string]int{}
	for _, b := range bookings {
		switch b["kind"] {
		case "ferry", "flight", "train", "cruise":
		default:
			continue
		}
		if !truth(b["depart"]) || !bookingIncludes(b["travelers"], str(q.Member["id"])) {
			continue
		}
		segments = append(segments, b)
		counts[str(b["date"])+str(b["depart"])]++
	}
	slices.SortFunc(segments, bookingOrder)
	estimates := map[[2]string]M{}
	for _, r := range q.Rows("SELECT * FROM connection_estimates WHERE trip=?", q.Trip) {
		estimates[[2]string{str(r["arriving"]), str(r["departing"])}] = r
	}
	result := []M{}
	for i := 1; i < len(segments); i++ {
		a, b := segments[i-1], segments[i]
		if obj(a["portCall"])["next"] == b["id"] || !truth(a["arrive"]) || counts[str(a["date"])+str(a["depart"])] > 1 || counts[str(b["date"])+str(b["depart"])] > 1 {
			continue
		}
		day := bookingWhen(a, "arrive")
		if day > str(b["date"]) {
			continue
		}
		cutoff := bookingWhen(b, "bagDropCloses")
		start, end := localInstant(day, str(a["arrive"]), zone), localInstant(cutoff, pickBooking(b, "bagDropCloses", "depart"), zone)
		if start == nil || end == nil {
			continue
		}
		gross := int(math.Floor(float64(end.Unix()-start.Unix()) / 60))
		if gross > 1440 {
			continue
		}
		estimate := estimates[[2]string{str(a["id"]), str(b["id"])}]
		low, high := estimate["minimum"], estimate["maximum"]
		margin := ""
		if low != nil {
			margin = fmt.Sprintf("Margen estimado de %d a %d min", gross-num(high), gross-num(low))
			if num(low) == num(high) {
				margin = fmt.Sprintf("Margen estimado de %d min", gross-num(low))
			}
		}
		result = append(result, M{"arriving": a["id"], "departing": b["id"], "day": cutoff, "gross": gross, "minimum": low, "maximum": high, "margin": margin,
			"impact": connectionImpact(gross, low, high, truth(b["bagDropCloses"])), "source": estimate["source"], "version": num(estimate["version"])})
	}
	return result
}
func (q *Request) getConnection(arriving, departing string) (M, M) {
	v := q.TripView()
	for _, r := range arr(v["connections"]) {
		c := obj(r)
		if c["arriving"] == arriving && c["departing"] == departing {
			return c, obj(v["places"])
		}
	}
	fail(404, "Conexión no disponible.")
	return nil, nil
}
func (q *Request) saveEstimate(d M) M {
	q.Writer()
	arriving, departing := field(d, "arriving", 160, true), field(d, "departing", 160, true)
	expected := version(d)
	c, _ := q.getConnection(arriving, departing)
	low, high, source := d["minimum"], d["maximum"], d["source"]
	if d["clear"] == true {
		low, high, source = nil, nil, nil
	} else {
		if !bookingInteger(low) || !bookingInteger(high) || num(low) < 0 || num(high) < num(low) || num(high) > 1440 || !slices.Contains([]string{"provider", "map", "personal", "osrm"}, str(source)) {
			fail(400, "Indica la fuente y un intervalo de 0 a 1440 minutos.")
		}
		low, high = int64(num(low)), int64(num(high))
	}
	if c["minimum"] == low && c["maximum"] == high && c["source"] == source {
		return M{"version": c["version"]}
	}
	if num(c["version"]) != expected {
		fail(409, "La estimación ha cambiado. Abre de nuevo el viaje.")
	}
	q.Exec(`INSERT INTO connection_estimates VALUES(?,?,?,?,?,?,?)
 ON CONFLICT(trip,arriving,departing) DO UPDATE SET minimum=excluded.minimum,maximum=excluded.maximum,source=excluded.source,version=excluded.version`, q.Trip, arriving, departing, low, high, source, expected+1)
	return M{"version": expected + 1}
}
