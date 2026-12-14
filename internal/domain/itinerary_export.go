package domain

import (
	"context"
	"fmt"
	"html"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

var tripKind = map[string]string{"activity": "Actividad", "restaurant": "Restaurante", "car": "Coche de alquiler", "cruise": "Crucero", "stay": "Alojamiento", "flight": "Vuelo", "transfer": "Traslado", "train": "Tren", "ferry": "Ferry"}
var pointLabel = map[string]string{"departureTerminal": "Terminal de salida", "arrivalTerminal": "Terminal de llegada", "departurePier": "Muelle de salida", "arrivalPier": "Muelle de llegada"}

func legName(b M) string {
	if s := str(b["location"]); s != "" {
		return s
	}
	return str(b["from"]) + " → " + str(b["to"])
}
func legClock(b M) string { return pickBooking(b, "depart", "checkIn") }
func sortedLegs(v any) []M {
	out := []M{}
	for _, b := range arr(v) {
		out = append(out, obj(b))
	}
	stamp := func(b M) string {
		h := legClock(b)
		if h == "" {
			h = "99"
		}
		return str(b["date"]) + h
	}
	slices.SortStableFunc(out, func(a, b M) int { return strings.Compare(stamp(a), stamp(b)) })
	return out
}
func joinNonempty(sep string, values ...string) string {
	filtered := []string{}
	for _, s := range values {
		if s != "" {
			filtered = append(filtered, s)
		}
	}
	return strings.Join(filtered, sep)
}
func (q *Request) format(s string, pairs ...any) string {
	s = q.t(s)
	for i := 0; i+1 < len(pairs); i += 2 {
		s = strings.ReplaceAll(s, "{"+str(pairs[i])+"}", str(pairs[i+1]))
	}
	return s
}
func (q *Request) boarding(b M) []string {
	parts := []string{}
	for _, k := range bookingPointNames[str(b["kind"])] {
		if truth(b[k]) {
			parts = append(parts, q.t(pointLabel[k])+": "+str(b[k]))
		}
	}
	return parts
}
func (q *Request) eventLabel(b M, k string) string {
	kind := str(b["kind"])
	switch k {
	case "bagDropCloses":
		return q.t("Cierre de equipaje")
	case "checkIn":
		return q.t("Entrada")
	case "depart":
		if bookingVisit(kind) {
			return q.t("Inicio")
		}
		if kind == "car" {
			return q.t("Recogida")
		}
		return q.t("Salida")
	default:
		if bookingVisit(kind) {
			return q.t("Fin")
		}
		if kind == "car" {
			return q.t("Devolución")
		}
		return q.t("Llegada")
	}
}
func (q *Request) facts(b M, printed bool, visible map[string]bool) string {
	date := func(day string) string {
		if printed && len(day) == 10 {
			return day[8:] + "/" + day[5:7] + "/" + day[:4]
		}
		return day
	}
	k := str(b["kind"])
	parts := q.boarding(b)
	if !printed {
		parts = append(parts, str(b["flightNumber"]))
		if k == "car" || k == "cruise" || k == "train" || bookingVisit(k) {
			parts = append(parts, q.t(tripKind[k]), pickBooking(b, "ship", "trainNumber"))
		}
		if k == "car" {
			parts = append(parts, q.t("Recogida"))
		}
	}
	if call := obj(b["portCall"]); visible[str(call["next"])] {
		parts = append(parts, q.format("Escala en {place} · siguiente salida {departure}", "place", b["to"], "departure", str(call["date"])+" "+str(call["depart"])))
		if truth(call["overlap"]) {
			parts = append(parts, q.t("Horarios solapados"))
		}
	}
	if m := obj(b["multiLeg"]); len(m) > 0 {
		parts = append(parts, q.format("Tramo {n} de {total}", "n", m["position"], "total", m["count"]))
	}
	if truth(b["platform"]) {
		parts = append(parts, q.format("Andén {platform}", "platform", b["platform"]))
	}
	if truth(b["arrive"]) {
		d, h := date(bookingWhen(b, "arrive")), str(b["arrive"])
		if printed {
			d, h = h, d
		}
		parts = append(parts, q.eventLabel(b, "arrive")+" "+d+" · "+h)
	}
	if truth(b["checkOutDate"]) {
		parts = append(parts, q.format("Salida del alojamiento {date}", "date", date(str(b["checkOutDate"]))))
	}
	if truth(b["bagDropCloses"]) {
		sep := " "
		if printed {
			sep = " · "
		}
		parts = append(parts, q.format("Cierre de equipaje {time}", "time", joinNonempty(sep, date(str(b["bagDropDate"])), str(b["bagDropCloses"]))))
	}
	if printed && b["durationMinutes"] != nil {
		parts = append(parts, q.format("Duración {minutes} min", "minutes", b["durationMinutes"]))
	}
	return joinNonempty(" · ", parts...)
}
func calendarText(s string) string {
	return strings.NewReplacer("\\", "\\\\", "\r\n", "\\n", "\r", "\\n", "\n", "\\n", ",", "\\,", ";", "\\;").Replace(s)
}
func (q *Request) Calendar() any {
	view := q.TripView()
	zone := str(view["timezone"])
	first := map[string]string{}
	legs := sortedLegs(view["bookings"])
	for _, b := range legs {
		g := obj(b["multiLeg"])
		if num(g["position"]) == 1 && legClock(b) != "" {
			first[str(g["id"])] = str(b["id"])
		}
	}
	lines := []string{"BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//TripPanel//Agenda//ES", "CALSCALE:GREGORIAN"}
	const layout = "20060102T150405Z"
	for _, b := range legs {
		k := str(b["kind"])
		day := str(b["date"])
		start := localInstant(day, legClock(b), zone)
		if start == nil && k != "stay" {
			continue
		}
		stamp, _ := time.Parse(time.RFC3339, str(b["updated"]))
		lines = append(lines, "BEGIN:VEVENT", "UID:"+q.Trip+"."+str(b["id"])+"@trippanel", "SEQUENCE:"+str(b["revision"]), "DTSTAMP:"+stamp.UTC().Format(layout))
		if start != nil {
			lines = append(lines, "DTSTART:"+start.Format(layout))
		} else {
			lines = append(lines, "DTSTART;VALUE=DATE:"+strings.ReplaceAll(day, "-", ""))
		}
		summary := joinNonempty(" ", str(b["flightNumber"]), legName(b))
		var description []string
		var place string
		switch k {
		case "flight", "ferry", "train", "transfer":
			description = []string{q.format("Origen: {place}", "place", b["from"]), q.format("Destino: {place}", "place", b["to"])}
			description = append(description, q.boarding(b)...)
			if truth(b["flightNumber"]) {
				description = append(description, q.format("Vuelo: {number}", "number", b["flightNumber"]))
			}
			if truth(b["bagDropCloses"]) {
				d, h := bookingWhen(b, "bagDropCloses"), str(b["bagDropCloses"])
				local := d + " " + h + " (" + zone + ")"
				if cutoff := localInstant(d, h, zone); cutoff != nil {
					local = cutoff.In(bookingZone(zone)).Format("2006-01-02 15:04-07:00")
				}
				description = append(description, q.t("Fin de facturación: ")+local)
			}
			if k == "train" {
				summary = joinNonempty(" ", q.t("Tren"), str(b["trainNumber"]), legName(b))
				if truth(b["trainNumber"]) {
					description = append(description, q.format("Número de tren: {number}", "number", b["trainNumber"]))
				}
				if truth(b["platform"]) {
					description = append(description, q.format("Andén: {platform}", "platform", b["platform"]))
				}
			}
		case "activity", "restaurant":
			summary = q.t(tripKind[k]) + ": " + legName(b)
			place = str(b["location"])
		case "car":
			summary = q.t(tripKind[k]) + ": " + legName(b)
			place = str(b["from"])
			description = []string{q.format("Oficina de recogida: {place}", "place", b["from"]), q.format("Oficina de devolución: {place}", "place", b["to"])}
		case "cruise":
			summary = joinNonempty(" · ", q.t("Crucero"), str(b["ship"]), legName(b))
			place = str(b["from"])
			description = []string{q.format("Puerto de salida: {port}", "port", b["from"]), q.format("Puerto de llegada: {port}", "port", b["to"])}
			if truth(b["ship"]) {
				description = append(description, q.format("Barco: {ship}", "ship", b["ship"]))
			}
		case "stay":
			place = str(b["location"])
			if start == nil {
				summary += " · " + q.t("Hora pendiente")
				if truth(b["checkOutDate"]) {
					lines = append(lines, "DTEND;VALUE=DATE:"+strings.ReplaceAll(str(b["checkOutDate"]), "-", ""))
				}
			}
			if truth(b["checkOutDate"]) {
				description = []string{q.format("Salida del alojamiento el {date}", "date", b["checkOutDate"])}
			}
		}
		lines = append(lines, "SUMMARY:"+calendarText(summary), "CATEGORIES:"+strings.ToUpper(k))
		if place != "" {
			lines = append(lines, "LOCATION:"+calendarText(place))
		}
		if len(description) > 0 {
			lines = append(lines, "DESCRIPTION:"+calendarText(strings.Join(description, "\n")))
		}
		if g := obj(b["multiLeg"]); num(g["position"]) > 1 && first[str(g["id"])] != "" {
			lines = append(lines, "RELATED-TO;RELTYPE=SIBLING:"+q.Trip+"."+first[str(g["id"])]+"@trippanel")
		}
		if start != nil && truth(b["arrive"]) {
			if end := localInstant(bookingWhen(b, "arrive"), str(b["arrive"]), zone); end != nil && end.After(*start) {
				lines = append(lines, "DTEND:"+end.Format(layout))
			}
		}
		lines = append(lines, "END:VEVENT")
	}
	var w strings.Builder
	for _, line := range append(lines, "END:VCALENDAR") {
		n := 0
		for _, r := range line {
			if n+utf8.RuneLen(r) > 75 {
				w.WriteString("\r\n ")
				n = 1
			}
			w.WriteRune(r)
			n += utf8.RuneLen(r)
		}
		w.WriteString("\r\n")
	}
	return q.File([]byte(w.String()), "text/calendar; charset=utf-8", "")
}

func (q *Request) pdf(v M, mine, private bool) any {

	me := str(v["me"])
	members := map[string]string{}
	for _, m := range arr(v["members"]) {
		members[str(obj(m)["id"])] = str(obj(m)["name"])
	}
	audience := q.t("Todo el grupo")
	if mine {
		audience = q.format("Para {name}", "name", members[me])
	}
	if private {
		audience += " · " + q.t("Incluye tus datos privados disponibles")
	}
	esc := html.EscapeString
	heading := `<span foreground="#13518a" size="small" weight="bold">TRIPPANEL     /     ` + esc(q.t("Itinerario de viaje")) + `</span>` + "\n" + `<span weight="bold" size="xx-large">` + esc(str(v["title"])) + "</span>\n" + esc(audience) + "\n" + esc(q.format("Copia del {date} · Horarios en {zone}", "date", time.Now().In(bookingZone(str(v["timezone"]))).Format("02/01/2006 15:04"), "zone", v["timezone"])) + "\n"
	pages := []string{}
	page := heading
	used := 0
	visible := map[string]bool{}
	legs := sortedLegs(v["bookings"])
	for _, b := range legs {
		if !mine || bookingIncludes(b["travelers"], me) {
			visible[str(b["id"])] = true
		}
	}
	for _, b := range legs {
		if !visible[str(b["id"])] {
			continue
		}
		k := str(b["kind"])
		day := str(b["date"])
		clock := legClock(b)
		if clock == "" {
			clock = q.t("Hora pendiente")
		}
		if k == "car" {
			clock = q.format("Recogida {time}", "time", clock)
		}
		label := joinNonempty(" · ", day[8:]+"/"+day[5:7]+"/"+day[:4], q.t(tripKind[k]), pickBooking(b, "flightNumber", "trainNumber", "ship"), str(b["provider"]))
		block := "\n" + `<span foreground="#13518a" weight="bold">` + esc(label) + "</span>\n" + `<span size="large" weight="bold">` + esc(clock+"   "+legName(b)) + "</span>\n"
		if facts := q.facts(b, true, visible); facts != "" {
			block += esc(facts) + "\n"
		}
		names := []string{}
		for _, p := range arr(b["travelers"]) {
			names = append(names, members[str(p)])
		}
		block += esc(q.t("Viajeros")+"  "+strings.Join(names, ", ")) + "\n"
		if private {
			p := obj(b["private"])
			for _, pair := range [][2]string{{"locator", "Localizador"}, {"groupLocator", "Localizador común"}, {"seat", "Coche y asiento"}, {"cabin", "Camarote"}, {"baggageAllowance", "Equipaje incluido"}, {"pickupInstructions", "Instrucciones de recogida"}, {"returnInstructions", "Instrucciones de devolución"}, {"note", "Nota privada"}, {"address", "Dirección o punto de encuentro"}, {"partySize", "Plazas reservadas"}} {
				if truth(p[pair[0]]) {
					block += "<b>" + esc(q.t(pair[1])) + "</b>  " + esc(str(p[pair[0]])) + "\n"
				}
			}
		}
		if mine {
			for _, x := range arr(v["connections"]) {
				c := obj(x)
				if c["departing"] == b["id"] {
					block += esc(q.connectionText(c)) + "\n"
				}
			}
		}
		size := strings.Count(block, "\n") + utf8.RuneCountInString(block)/86
		if used > 0 && used+size > 39 {
			pages = append(pages, page)
			page = heading
			used = 0
		}
		page += block
		used += size
	}
	if used == 0 {
		page += "\n" + esc(q.t("No hay reservas.")) + "\n"
	}
	pages = append(pages, page)
	// Pango shapes international text and picks the local fallback font per script.
	// Use private files, never include the itinerary in process arguments.
	ctx, cancel := context.WithTimeout(q.R.Context(), 60*time.Second)
	defer cancel()
	dir, err := os.MkdirTemp("", "trip-print-")
	check(err)
	defer os.RemoveAll(dir)
	q.Reopen(func() {
		defer waitForDocument(ctx, 503)()
		files := []string{}
		for i, text := range pages {
			src := filepath.Join(dir, "page.txt")
			path := filepath.Join(dir, fmt.Sprintf("%04d.pdf", i))
			text += fmt.Sprintf("\n<small>TripPanel     ·     %d / %d</small>", i+1, len(pages))
			check(os.WriteFile(src, []byte(text), 0600))
			cmd := exec.CommandContext(ctx, "pango-view", "--no-display", "--markup", "--pixels", "--margin=36", "--width=523", "--wrap=word-char", "--font=Sans 10", "--spacing=3", "--foreground=#12233f", "--output="+path, src)
			if cmd.Run() != nil {
				fail(503, "No se pudo generar el PDF.")
			}
			files = append(files, path)
		}
		if len(files) > 1 {
			out := filepath.Join(dir, "itinerary.pdf")
			if exec.CommandContext(ctx, "pdfunite", append(files, out)...).Run() != nil {
				fail(503, "No se pudo generar el PDF.")
			}
		}
	})
	out := filepath.Join(dir, "0000.pdf")
	if len(pages) > 1 {
		out = filepath.Join(dir, "itinerary.pdf")
	}
	data, err := os.ReadFile(out)
	check(err)
	return q.File(data, "application/pdf", q.t("itinerario.pdf"))
}
func (q *Request) connectionText(c M) string {
	margin := str(c["margin"])
	if margin == "" {
		margin = "Duración del traslado pendiente"
	}
	return joinNonempty(" · ", q.t(str(c["impact"])), q.format("{minutes} min de margen bruto", "minutes", c["gross"]), q.t(margin))
}
