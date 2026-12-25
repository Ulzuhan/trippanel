package domain

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var routeKey = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}/[A-Za-z0-9_-]{1,64}$`)
var routeHost = regexp.MustCompile(`^[a-z][a-z0-9-]{0,62}(?:\.internal)?$`)

func routingSettings() (string, string) {
	raw := strings.TrimSpace(os.Getenv("TRIPPANEL_OSRM_URL"))
	dataset := strings.TrimSpace(os.Getenv("TRIPPANEL_OSRM_DATASET"))
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "http" && u.Scheme != "https" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || u.Path != "" && u.Path != "/" || u.Port() == "0" || dataset == "" || utf8.RuneCountInString(dataset) > 100 || strings.IndexFunc(dataset, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 {
		return "", ""
	}
	host := strings.ToLower(u.Hostname())
	ip := net.ParseIP(host)
	if !ip.IsLoopback() && !ip.IsPrivate() && !routeHost.MatchString(host) {
		return "", ""
	}
	return u.Scheme + "://" + u.Host, dataset
}
func routingAvailable() bool { origin, _ := routingSettings(); return origin != "" }
func (q *Request) routePoints(d M) []M {
	q.Writer()
	day := bookingDay(field(d, "day", 160, true), "Comprueba el día de la idea.")
	stops := arr(d["stops"])
	if len(stops) < 2 || len(stops) > 10 {
		fail(400, "Elige el inicio, el destino y hasta ocho visitas intermedias.")
	}
	const invalid = "Las visitas intermedias deben ser ideas distintas del inicio y del destino."
	keys := map[string]bool{}
	for i, v := range stops {
		k := str(obj(v)["key"])
		if !routeKey.MatchString(k) {
			fail(400, "Selecciona una parada del viaje.")
		}
		if keys[k] && !(i == len(stops)-1 && k == obj(stops[0])["key"]) || i > 0 && i < len(stops)-1 && !strings.HasPrefix(k, "idea/") {
			fail(400, invalid)
		}
		keys[k] = true
	}
	if len(keys) < 2 {
		fail(400, invalid)
	}
	visible := map[string]M{}
	for k := range keys {
		id, _, _ := strings.Cut(k, "/")
		if id != "idea" {
			row := q.bookingRow(id)
			b := readBooking(row["data"])
			b["revision"] = row["revision"]
			if !canRead(b, str(q.Member["id"])) {
				fail(404, "Parada no disponible.")
			}
			visible[id] = b
		}
	}
	places := q.memberPlaces(visible, truth(q.One("SELECT demo FROM trips WHERE id=?", q.Trip)["demo"]))
	var points []M
	for _, v := range stops {
		stop := obj(v)
		id, slot, _ := strings.Cut(str(stop["key"]), "/")
		var point M
		var current string
		if id == "idea" {
			point = q.One("SELECT day,lat,lon FROM ideas WHERE trip=? AND id=? AND deleted=0 AND (shared=1 OR owner=?)", q.Trip, slot, q.Member["id"])
			if point == nil {
				fail(404, "Parada no disponible.")
			}
			current = str(point["day"])
		} else {
			b := visible[id]
			if !bookingInteger(stop["revision"]) || num(stop["revision"]) != num(b["revision"]) {
				fail(409, "El horario de una reserva ha cambiado. Vuelve a abrir el viaje.")
			}
			current = str(b["date"])
			switch slot {
			case "to":
				current = bookingWhen(b, "arrive")
			case "checkout":
				slot = "location"
				current = str(b["checkOutDate"])
			case "bagDrop":
				slot = "from"
				current = str(b["bagDropDate"])
			case "end":
				slot = "location"
				current = ""
				if bookingVisit(str(b["kind"])) {
					current = str(b["arriveDate"])
				}
			}
			point = obj(obj(places[id])[slot])
		}
		lat, lon := coordinates(stop)
		if current != day || lat == nil || point["lat"] != lat || point["lon"] != lon {
			fail(409, "Una parada ha cambiado. Actualiza el viaje antes de calcular la ruta.")
		}
		points = append(points, M{"lat": lat, "lon": lon})
	}
	return points
}

const noRouter = "El motor de rutas no está configurado."
const routerDown = "El motor de rutas no está disponible. Puedes introducir tu estimación."

var routeClient = &http.Client{
	Timeout:       4 * time.Second,
	Transport:     &http.Transport{DisableCompression: true, IdleConnTimeout: 30 * time.Second},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (q *Request) driving(points []M, table bool) M {
	origin, dataset := routingSettings()
	if origin == "" {
		fail(503, noRouter)
	}
	service, options := "route", "overview=false&steps=false&alternatives=false"
	if table {
		service, options = "table", "annotations=duration"
	}
	coords, radii := []string{}, []string{}
	for _, p := range points {
		lat, lon := coordinates(p)
		if lat == nil {
			fail(422, "Ubica ambas paradas en el mapa del viaje.")
		}
		coords = append(coords, fmt.Sprintf("%.6f,%.6f", lon, lat))
		radii = append(radii, "250")
	}
	endpoint := origin + "/" + service + "/v1/driving/" + strings.Join(coords, ";") + "?" + options + "&skip_waypoints=true&generate_hints=false&radiuses=" + strings.Join(radii, ";")
	var data M
	q.Reopen(func() {
		req, e := http.NewRequestWithContext(q.R.Context(), http.MethodGet, endpoint, nil)
		if e != nil {
			fail(503, routerDown)
		}
		req.Header.Set("Accept", "application/json")
		response, e := routeClient.Do(req)
		if e != nil {
			fail(503, routerDown)
		}
		defer response.Body.Close()
		body, e := io.ReadAll(io.LimitReader(response.Body, 32769))
		if e != nil || len(body) > 32768 || response.StatusCode != 200 && response.StatusCode != 400 || json.Unmarshal(body, &data) != nil {
			fail(503, routerDown)
		}
		switch data["code"] {
		case "NoRoute", "NoSegment", "NoTable":
			fail(422, "El mapa disponible no tiene una ruta en coche entre estas paradas.")
		}
		if response.StatusCode != 200 || data["code"] != "Ok" {
			fail(503, routerDown)
		}
	})
	out := M{"dataset": dataset, "openStreetMap": true}
	if table {
		const invalid = "El motor devolvió una tabla de tiempos no válida."
		matrix := arr(data["durations"])
		if len(matrix) != len(points) || truth(data["fallback_speed_cells"]) {
			fail(503, invalid)
		}
		for _, line := range matrix {
			row := arr(line)
			if len(row) != len(points) {
				fail(503, invalid)
			}
			for _, v := range row {
				if n, ok := v.(float64); v != nil && (!ok || n < 0 || n > 1e12) {
					fail(503, invalid)
				}
			}
		}
		out["seconds"] = matrix
	} else {
		routes := arr(data["routes"])
		if len(routes) == 0 {
			fail(503, routerDown)
		}
		route := obj(routes[0])
		seconds, valid := route["duration"].(float64)
		metres, ok := route["distance"].(float64)
		if !valid || !ok || seconds < 0 || metres < 0 {
			fail(503, routerDown)
		}
		minutes := math.Ceil(seconds / 60)
		if minutes > 1440 {
			fail(422, "El trayecto calculado supera las 24 horas de esta conexión.")
		}
		out["minutes"], out["metres"] = minutes, math.RoundToEven(metres)
	}
	return out
}
func (q *Request) BookingRoute() any {
	a, d := q.Action, q.Data
	if len(a) >= 3 && a[0] == "bookings" && a[2] == "wallet" {
		return q.bookingWallet(a[1], a[3:])
	}
	if !q.Write {
		if len(a) == 2 && a[0] == "documents" {
			return q.downloadDocument(a[1])
		}
		if len(a) == 4 && a[0] == "connections" && a[3] == "driving" {
			q.Writer()
			if !routingAvailable() {
				fail(503, noRouter)
			}
			_, places := q.getConnection(a[1], a[2])
			origin, destination := obj(obj(places[a[1]])["to"]), obj(obj(places[a[2]])["from"])
			if origin["lat"] == nil || destination["lat"] == nil {
				fail(422, "Ubica ambas paradas en el mapa del viaje.")
			}
			return q.driving([]M{origin, destination}, false)
		}
	} else {
		switch strings.Join(a, "/") {
		case "day-route/driving":
			return q.driving(q.routePoints(d), true)
		case "documents":
			return q.PutDocument(d)
		case "documents/access":
			return q.saveDocument(d, true)
		case "connection-estimate":
			return q.saveEstimate(d)
		case "ticket-times":
			q.Writer()
			return q.ticketTimes(d)
		case "bookings":
			id := q.NewBooking(d, "manual", nil)
			result := M{"id": id}
			if truth(d["additionalLegs"]) {
				result["legIds"] = q.LegIDs(id)
			}
			return result
		case "proposals/review", "proposals/submit":
			return q.reconcileSchedule(a[1] == "submit")
		case "booking-changes":
			return q.ProposeBookingChange(d)
		case "proposals":
			q.ProposeTime(d)
			return M{}
		}
		if len(a) == 3 {
			switch {
			case a[0] == "bookings" && a[2] == "time":
				return q.updateTime(a[1], d)
			case a[0] == "bookings" && a[2] == "booker":
				return q.saveBooker(a[1], d)
			case a[0] == "changes" && (a[2] == "undo" || a[2] == "reopen"):
				return q.revisitSchedule(a[1], a[2], d)
			case a[0] == "bookings" && a[2] == "place":
				return q.savePlace(a[1], d)
			case a[0] == "bookings" && a[2] == "flight-outcome":
				return q.recordOutcome(a[1], d)
			case a[0] == "changes" && a[2] == "decline":
				return q.declineBookingChange(a[1])
			case a[0] == "changes" && a[2] == "approve":
				return q.Approve(a[1], str(d["confirmBooking"]))
			}
		}
	}
	fail(404, "Ruta desconocida.")
	return nil
}
