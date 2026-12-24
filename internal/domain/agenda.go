package domain

import (
	"bytes"
	_ "embed"
	"encoding/base64"
	"fmt"
	"html"
	"io"
	"maps"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

//go:embed portable.css
var portableStyle string

func esc(v any) string { return html.EscapeString(str(v)) }
func (q *Request) rememberPageLanguage() {
	if len(q.R.URL.Query()["lang"]) == 1 && q.R.URL.Query().Get("lang") == q.Lang {
		http.SetCookie(q.W, &http.Cookie{Name: "tp_lang", Value: q.Lang, Path: "/", MaxAge: 31536000, HttpOnly: true, SameSite: http.SameSiteLaxMode, Secure: strings.HasPrefix(q.App.Auth.Origin, "https://")})
	}
}

// The public page is standalone. Its appearance can be changed without
// JavaScript, storage or any connection to the viewer's account.
func (q *Request) scheduleTheme() string {
	if q.R != nil {
		switch q.R.URL.Query().Get("theme") {
		case "light":
			return "light"
		case "dark":
			return "dark"
		}
	}
	return "auto"
}

func (q *Request) Summary(public bool) any {
	publicRequest := *q
	publicRequest.Member = nil
	publicRequest.PublicTravelers = false
	intro := ""
	if public {
		links := []string{}
		theme := q.scheduleTheme()
		suffix := ""
		if theme != "auto" {
			suffix = "&amp;theme=" + theme
		}
		for _, item := range [][2]string{{"es", "Español"}, {"en", "English"}, {"fr", "Français"}, {"de", "Deutsch"}} {
			if item[0] != q.Lang {
				links = append(links, fmt.Sprintf(`<a href="?lang=%[1]s%[3]s" hreflang="%[1]s" lang="%[1]s">%[2]s</a>`, item[0], item[1], suffix))
			}
		}
		intro = `<nav class="schedule-preferences" aria-label="` + esc(q.t("Idioma")) + `">` + strings.Join(links, " · ") + "</nav>"
		intro += `<nav class="schedule-preferences" aria-label="` + esc(q.t("Tema")) + `">`
		for _, item := range [][2]string{{"light", "Claro"}, {"dark", "Oscuro"}} {
			current := ""
			if item[0] == theme {
				current = ` aria-current="true"`
			}
			intro += fmt.Sprintf(`<a href="?lang=%s&amp;theme=%s"%s>%s</a> `, esc(q.Lang), item[0], current, esc(q.t(item[1])))
		}
		intro += "</nav>"
		q.rememberPageLanguage()
	}
	var buf bytes.Buffer
	publicRequest.writeAgenda(&buf, publicRequest.TripView(), downloadOptions{}, intro)
	return q.File(buf.Bytes(), "text/html; charset=utf-8", "")
}
func (q *Request) Example() any {
	stepText := q.R.URL.Query().Get("paso")
	step := num(stepText)
	if stepText != "" && (stepText != str(step) || step < 0 || step > 4) {
		fail(400, "Paso no válido.")
	}
	q.Exec("SAVEPOINT example")
	q.Session = key()
	q.Exec("INSERT INTO sessions VALUES(?)", q.Session)
	q.SelectTrip(q.CreateTrip(nil, true))
	for i := 1; i <= step; i++ {
		id := "m0" + str(i)
		q.Replay(id)
		if i == 3 {
			q.Approve(id, "")
		}
	}
	// Compute the same margin Alex sees in Today. Pass only the public view to the page.
	personal := M{"timezone": demo["timezone"]}
	q.BookingView(personal)
	buffer := ""
	if links := arr(personal["connections"]); len(links) > 0 {
		minutes := num(obj(links[0])["gross"])
		buffer = fmt.Sprintf("%d min", minutes)
		if minutes >= 60 {
			buffer = fmt.Sprintf("%d h %02d", minutes/60, minutes%60)
		}
	}
	q.Member = nil
	view := q.TripView()
	q.Exec("ROLLBACK TO example")
	q.Exec("RELEASE example")
	return q.examplePage(view, step, buffer)
}

type agenda struct {
	*Request
	v                            M
	o                            downloadOptions
	w                            io.Writer
	remaining, embedded, visible map[string]bool
	names, titles                map[string]string
}

func (a *agenda) emit(s string, args ...any) { _, err := fmt.Fprintf(a.w, s, args...); check(err) }
func (q *Request) writeAgenda(w io.Writer, v M, o downloadOptions, intro string) {
	a := agenda{q, v, o, w, map[string]bool{}, map[string]bool{}, map[string]bool{}, map[string]string{}, map[string]string{}}
	for _, id := range o.selected {
		a.remaining[id] = true
	}
	legs := sortedLegs(v["bookings"])
	for _, b := range legs {
		a.visible[str(b["id"])] = true
		a.titles[str(b["id"])] = legName(b)
	}
	for _, x := range arr(v["members"]) {
		a.names[str(obj(x)["id"])] = str(obj(x)["name"])
	}
	private := v["me"] != nil
	body := "<body>"
	if !private {
		body = `<body data-schedule="` + q.scheduleTheme() + `">`
	}
	stamp := time.Now().In(bookingZone(str(v["timezone"]))).Format("02/01/2006 15:04")
	a.emit(`<!doctype html><html lang="%s"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>%s · TripPanel</title><style>%s</style></head>%s<main><strong>TripPanel</strong><h1>%s</h1><p>%s · %s</p>%s`, q.Lang, esc(v["title"]), portableStyle, body, esc(v["title"]), q.format("Actualizado el {date}", "date", stamp), esc(v["timezone"]), intro)
	if private {
		a.emit(`<p>%s. %s</p><section id="offline-next" hidden><strong></strong><h2></h2><p></p><a></a></section>`, q.format("Billetes seleccionados · {n}", "n", len(a.remaining)), q.t("Esta copia no se actualiza sola. Si cambia el viaje, descarga otra."))
		if o.folder && len(o.selected) > 0 {
			a.emit("<p>%s</p>", q.t("Para abrir un billete, busca su número en la carpeta adjuntos junto a esta agenda."))
		}
	}
	a.emit("<ul>")
	for _, b := range legs {
		a.leg(b, private)
	}
	if len(a.remaining) > 0 {
		fail(404, "Reserva no disponible.")
	}
	if len(legs) == 0 {
		a.emit("<li>%s</li>", q.t("Aún no hay reservas."))
	}
	a.emit("</ul>")
	if private {
		a.extras()
		attrs := ""
		if o.schedule && q.Member["role"] != "viewer" {
			attrs = a.scopeAttrs()
		}
		a.emit(`<script%s>%s</script>`, attrs, resource("web/offline.js"))
	}
	a.emit("</main></body></html>")
}
func (a *agenda) leg(b M, private bool) {
	id := str(b["id"])
	attrs := ""
	if instants := obj(a.v["bookingInstants"])[id]; instants != nil {
		moments := []any{}
		for _, k := range []string{"depart", "arrive", "bagDropCloses", "checkIn"} {
			if value := obj(instants)[k]; value != nil {
				label := a.eventLabel(b, k) + " · " + bookingWhen(b, k) + " · " + str(b[k])
				moments = append(moments, []any{num(value) / 60, label})
			}
		}
		attrs = fmt.Sprintf(` id="tramo-%s" data-moments="%s" data-title="%s"`, esc(id), esc(jsonText(moments)), esc(legName(b)))
	}
	clock := a.t("Hora pendiente")
	if h := legClock(b); h != "" {
		clock = `<span class="t">` + esc(h) + "</span>"
	}
	a.emit(`<li%s><small>%s</small><h2>%s · %s</h2><p>%s</p>`, attrs, esc(b["date"]), clock, esc(legName(b)), esc(a.facts(b, false, a.visible)))
	if private {
		if a.o.instructions {
			for _, pair := range [][2]string{{"pickupInstructions", "Recogida"}, {"returnInstructions", "Devolución"}} {
				if text := obj(b["private"])[pair[0]]; truth(text) {
					a.emit("<p><b>%s</b> · %s</p>", a.t(pair[1]), esc(text))
				}
			}
		}
		if truth(b["trackingNumber"]) {
			a.emit(`<div data-flight-status="%s" data-day="%s" data-origin-day="%s"></div>`, esc(b["trackingNumber"]), esc(b["date"]), esc(b["trackingDate"]))
		}
		if a.o.places && b["kind"] == "flight" {
			data := M{"booking": bookingSubset(b, "kind", "from", "to", "departureTerminal", "arrivalTerminal"), "places": obj(obj(a.v["places"])[id])}
			a.emit(`<div data-flight-plans="%s"></div>`, esc(jsonText(data)))
		}
		if a.o.schedule && truth(b["canPropose"]) {
			a.emit(`<button type="button" data-booking="%s" data-kind="%s" data-version="%s" data-schedule="%s">%s</button>`, esc(id), esc(b["kind"]), esc(b["revision"]), esc(jsonText(bookingSchedule(b))), a.t("Preparar cambio de horario"))
		}
		anchor := false
		for _, ticket := range availableTickets(b) {
			if !a.remaining[str(ticket["id"])] {
				continue
			}
			if !anchor {
				a.emit(`<div id="adjuntos-%s"></div>`, esc(id))
				anchor = true
			}
			a.ticket(ticket)
		}
	}
	a.emit("</li>")
}
func (a *agenda) ticket(ticket M) {
	id, original := str(ticket["id"]), str(ticket["original"])
	delete(a.remaining, id)
	name := str(ticket["name"])
	prior := truth(ticket["previous"])
	marker := ""
	if prior {
		marker = " data-previous"
	}
	if name != "" {
		label := "Compartido contigo"
		if ticket["travelers"] != nil {
			if truth(ticket["travelers"]) {
				label = "Compartido por ti"
			} else {
				label = "Solo tú"
			}
		}
		a.emit("<p><strong>%s</strong> · %s</p>", esc(name), a.t(label))
	}
	if path := a.o.paths[id]; path != "" {
		label := "Billete"
		if prior {
			label = "Billete anterior al cambio"
		}
		a.emit(`<p%s>%s · <a data-file="%s">%s</a></p>`, marker, a.t(label), esc(path), esc(path))
		return
	}
	if a.embedded[original] {
		a.emit(`<p%s><a href="#billete-%s">%s</a></p>`, marker, esc(original), a.t("Ver billete compartido"))
		return
	}
	a.embedded[original] = true
	doc := a.Document(id)
	ext := strings.TrimPrefix(filepath.Ext(str(doc["name"])), ".")
	if name == "" {
		name = a.format("billete.{ext}", "ext", ext)
	}
	label := a.format("Guardar billete {ext}", "ext", strings.ToUpper(ext))
	if prior {
		label = a.t("Guardar billete anterior al cambio")
	}
	a.emit(`<div id="billete-%s"%s><p><a href="data:%s;base64,`, esc(original), marker, documentTypes[ext])
	encoder := base64.NewEncoder(base64.StdEncoding, a.w)
	_, err := encoder.Write(doc["content"].([]byte))
	check(err)
	check(encoder.Close())
	a.emit(`" download="%s">%s</a></p></div>`, esc(name), esc(label))
}
func (a *agenda) scopeAttrs() string {
	return fmt.Sprintf(` data-trip="%s" data-member="%s"`, esc(a.Trip), esc(a.Member["id"]))
}
func (a *agenda) scope(m M) string {
	if truth(m["shared"]) {
		return a.t("Grupo")
	}
	return a.t("Personal")
}
func (a *agenda) extras() {
	v := a.v
	writable := a.Member["role"] != "viewer"
	if truth(v["connections"]) {
		a.emit("<section><h2>%s</h2><ul>", a.t("Mis conexiones"))
		for _, x := range arr(v["connections"]) {
			c := obj(x)
			a.emit("<li><strong>%s · %s</strong><p>%s</p></li>", esc(c["day"]), esc(a.titles[str(c["departing"])]), esc(a.connectionText(c)))
		}
		a.emit("</ul></section>")
	}
	if truth(v["checklist"]) {
		a.emit(`<section id="offline-checklist"%s><h2>%s</h2>`, a.scopeAttrs(), a.t("Preparativos"))
		for _, kind := range [][2]string{{"task", "Tareas"}, {"packing", "Equipaje"}} {
			started := false
			for _, x := range arr(v["checklist"]) {
				t := obj(x)
				if t["kind"] != kind[0] {
					continue
				}
				if !started {
					a.emit("<h3>%s</h3><ul>", a.t(kind[1]))
					started = true
				}
				attrs := "disabled"
				if writable {
					attrs = fmt.Sprintf(`data-id="%s" data-version="%s"`, esc(t["id"]), esc(t["version"]))
				}
				if truth(t["done"]) {
					attrs += " checked"
				}
				name := a.names[str(t["assignee"])]
				if name == "" {
					name = a.t("Sin asignar")
				}
				a.emit(`<li><label><input type="checkbox" %s> %s</label> <small>%s</small></li>`, attrs, esc(t["name"]), esc(joinNonempty(" · ", a.scope(t), name, str(t["day"]))))
			}
			if started {
				a.emit("</ul>")
			}
		}
		if writable {
			a.emit(`<p>%s</p><button id="save-checklist" disabled>%s</button>`, a.t("Marca lo que hayas preparado. Antes de cerrar esta copia, guarda los cambios e impórtalos en Viaje → Preparativos cuando vuelvas a tener conexión."), a.t("Guardar cambios de preparativos"))
		}
		a.emit("</section>")
	}
	if a.o.guide {
		a.emit(`<style>%s</style><details><summary>%s</summary><div data-passenger-guide></div><script>%s</script></details>`, resource("web/passenger-guide.css"), a.t("Visados y derechos en Filipinas"), resource("web/passenger-guide.js"))
	}
	if truth(v["planned"]) {
		a.emit("<section><h2>%s</h2><ul>", a.t("Itinerario por confirmar"))
		for _, b := range sortedLegs(v["planned"]) {
			clock := legClock(b)
			if clock == "" {
				clock = a.t("Hora pendiente")
			}
			a.emit("<li>%s · %s · %s</li>", esc(b["date"]), esc(clock), esc(legName(b)))
		}
		a.emit("</ul></section>")
	}
	if a.o.costs != "none" {
		a.costSection()
	}
	if a.o.notes != "none" {
		a.emit(`<section id="trip-notes"%s><h2>%s</h2>`, a.scopeAttrs(), a.t("Notas del viaje"))
		editing := false
		for _, x := range arr(v["notes"]) {
			n := obj(x)
			a.emit("<article><h3>%s</h3><p>%s</p>", esc(n["title"]), esc(joinNonempty(" · ", a.scope(n), str(n["day"]))))
			if writable && n["owner"] == v["me"] {
				editing = true
				a.emit(`<label>%s<textarea rows="5" style="display:block;width:95%%" maxlength="8000" data-id="%s" data-version="%s">
%s</textarea></label><button type="button" disabled>%s</button>`, esc(a.format("Texto de {title}", "title", n["title"])), esc(n["id"]), esc(n["version"]), esc(n["body"]), a.t("Guardar cambio de esta nota"))
			} else {
				a.emit(`<p style="white-space:pre-wrap;overflow-wrap:anywhere">%s</p>`, esc(n["body"]))
			}
			a.emit("</article>")
		}
		if editing {
			a.emit("<p>%s</p>", a.t("Guarda cada nota editada antes de cerrar la copia. Al volver a tener red, abre Notas del viaje y selecciona Importar nota editada."))
		}
		a.emit("</section>")
	}
	if a.o.ideas != "none" {
		a.emit(`<section id="trip-ideas"%s data-day="%s" data-points="%d"><h2>%s</h2>`, a.scopeAttrs(), esc(v["date"]), num(a.o.places), a.t("Ideas del viaje"))
		count := 0
		for _, x := range arr(v["ideas"]) {
			i := obj(x)
			if a.o.ideas != "all" && (a.o.ideas == "shared") != truth(i["shared"]) {
				continue
			}
			count++
			a.emit(`<article><h3>%s</h3><p><time>%s</time> · %s</p><p data-note>%s</p>`, esc(i["name"]), esc(i["day"]), a.scope(i), esc(i["note"]))
			if a.o.places && i["lat"] != nil {
				a.emit(`<p data-lat="%s" data-lon="%s">%s, %s</p>`, esc(i["lat"]), esc(i["lon"]), esc(i["lat"]), esc(i["lon"]))
			}
			if writable && i["owner"] == v["me"] {
				a.emit(`<button type="button" data-id="%s" data-version="%s">%s</button>`, esc(i["id"]), esc(i["version"]), a.t("Editar idea"))
			}
			a.emit("</article>")
		}
		if count == 0 {
			a.emit("<p>%s</p>", a.t("No hay ideas en esta selección."))
		}
		if writable {
			a.emit(`<button type="button" data-new>%s</button><p>%s</p>`, a.t("Nueva idea personal"), a.t("Guarda cada cambio en un archivo antes de cerrar la copia. Al recuperar la conexión, abre Viaje → Ideas → Importar idea editada."))
		}
		a.emit("</section>")
	}
	if a.o.places {
		a.mapSection()
	}
}
func (a *agenda) costSection() {
	costs := obj(a.v["costs"])
	if !truth(costs["entries"]) {
		return
	}
	shown := func(v any) string {
		s := str(v)
		if a.Lang != "en" {
			s = strings.ReplaceAll(s, ".", ",")
		}
		return s
	}
	a.emit("<section><h2>%s</h2>", a.t("Costes del viaje"))
	for _, g := range [][2]string{{"personal", "Personales"}, {"shared", "Compartidos"}} {
		sums := obj(obj(costs["totals"])[g[0]])
		if len(sums) == 0 {
			continue
		}
		totals := []string{}
		for _, code := range slices.Sorted(maps.Keys(sums)) {
			totals = append(totals, shown(sums[code])+" "+code)
		}
		a.emit("<h3>%s</h3><p>%s · %s</p><ul>", a.t(g[1]), a.t("Total por moneda"), esc(strings.Join(totals, " · ")))
		for _, x := range arr(costs["entries"]) {
			c := obj(x)
			if truth(c["shared"]) != (g[0] == "shared") {
				continue
			}
			details := joinNonempty(" · ", str(c["day"]), a.names[str(c["owner"])], a.titles[str(c["booking"])])
			a.emit("<li><strong>%s · %s %s</strong><p>%s</p></li>", esc(c["name"]), esc(shown(c["amount"])), esc(c["currency"]), esc(details))
		}
		a.emit("</ul>")
	}
	a.emit("</section>")
}
func (a *agenda) mapSection() {
	a.emit("<section><h2>%s</h2>", a.t("Mapa del viaje"))
	points := false
	for _, slots := range obj(a.v["places"]) {
		for _, p := range obj(slots) {
			if obj(p)["lat"] != nil {
				points = true
			}
		}
	}
	if points {
		legs, windows := []M{}, []M{}
		days := map[string]bool{}
		rangeDay := false
		for _, x := range arr(a.v["bookings"]) {
			b := obj(x)
			legs = append(legs, bookingSubset(b, "id", "kind", "from", "to", "location", "date", "depart", "arrive", "arriveDate", "bagDropCloses", "bagDropDate", "checkIn", "checkOutDate", "portCall"))
			for _, k := range []string{"date", "arriveDate", "bagDropDate", "checkOutDate"} {
				if truth(b[k]) {
					days[str(b[k])] = true
				}
			}
			if str(obj(b["portCall"])["date"]) > bookingWhen(b, "arrive") {
				rangeDay = true
			}
		}
		for _, x := range arr(a.v["connections"]) {
			windows = append(windows, bookingSubset(obj(x), "arriving", "departing", "gross", "day"))
		}
		data := M{"bookings": legs, "places": a.v["places"], "connections": windows}
		a.emit("<label>%s ", a.t("Día del viaje"))
		dates := slices.Sorted(maps.Keys(days))
		if rangeDay && len(dates) > 0 {
			a.emit(`<input id="offline-day" type="date" min="%s" max="%s">`, esc(dates[0]), esc(dates[len(dates)-1]))
		} else {
			a.emit(`<select id="offline-day"><option value="">%s</option>`, a.t("Todos los días"))
			for _, day := range dates {
				a.emit(`<option value="%s">%s</option>`, esc(day), esc(day))
			}
			a.emit("</select>")
		}
		a.emit(`</label><canvas id="offline-map" role="img" aria-label="%s" style="display:block;width:100%%;max-width:46rem;height:240px;margin-top:1rem"></canvas><small>%s</small><ol id="offline-stops"></ol><script id="map-data" type="application/json">%s</script><script id="map-land" type="application/json">%s</script>`, a.t("Mapa de las paradas numeradas"), a.t("Cartografía de Natural Earth · líneas entre paradas"), jsonText(data), resource("web/land.json"))
	} else {
		a.emit("<p>%s</p>", a.t("No hay paradas con coordenadas disponibles."))
	}
	a.emit(`</section><details id="offline-route"><summary>%s</summary><div></div></details>`, a.t("Ordenar paradas"))
}
