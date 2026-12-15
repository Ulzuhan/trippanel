package domain

import (
	"bytes"
	"html/template"
)

// The five public steps only expose the same itinerary facts as a public
// summary. Never serialize the workspace, session or attachments into HTML.
var exampleTemplate = template.Must(template.New("demo").Parse(`<!doctype html>
<html lang="{{.Lang}}" data-kc-host="trippanel">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Title}} · TripPanel</title>
<link rel="stylesheet" href="/style.css">
<link rel="stylesheet" href="/horizon.css">
<link rel="stylesheet" href="/kc/nav.css">
<link rel="stylesheet" href="/trip.css">
<script src="/demo-header.js" defer></script>
</head>
<body>
<div id="suite" data-house="{{.House}}"><a href="/">TripPanel</a></div>
<main id="app" class="example">
  <header class="intro trip-cover itinerary-cover">
    <img class="demo-photo" src="/coron.webp" alt="">
    <div class="identity"><h1>{{.Title}}</h1><p class="meta">{{.Subtitle}}</p></div>
  </header>
  <nav class="steps" aria-label="{{.StepsLabel}}">
    {{range .Steps}}<a aria-label="{{.Number}} · {{.Name}}" href="/demo?paso={{.Step}}&amp;lang={{$.Lang}}" {{if .Active}}aria-current="step"{{end}}><span>{{.Number}}</span>{{.Name}}</a>{{end}}
  </nav>
  <div class="example-layout">
    <section class="panel example-story">
      <h2>{{.Heading}}</h2><p>{{.Story}}</p>
      {{if .Buffer}}<div class="example-buffer"><strong>{{.Buffer}}</strong><span>{{.Until}}</span></div>{{end}}
      <a class="button primary" href="/demo?paso={{.Next}}&amp;lang={{.Lang}}">{{.NextLabel}} <span aria-hidden="true">→</span></a>
      <a class="demo-ticket" href="/demo/billete-ferry.pdf">{{.Ticket}}</a>
    </section>
    <section class="panel example-stops">
      <h2>{{.Itinerary}}</h2>
      <ol>{{range .Legs}}
        <li><span>{{.Clock}}</span><div><h3>{{.Title}}</h3><p>{{.Kind}}{{if .Facts}} · {{.Facts}}{{end}}</p></div></li>
      {{end}}</ol>
    </section>
  </div>
  <a class="example-home" href="/?lang={{.Lang}}"><span aria-hidden="true">←</span> {{.Back}}</a>
</main>
</body></html>`))

func (q *Request) examplePage(view M, step int, buffer string) any {
	q.rememberPageLanguage()
	steps := []struct{ name, story string }{
		{"Reservas iniciales", "El ferry llega a las 11:50. El vuelo sale a las 15:40 y la entrega de equipaje cierra a las 14:55."},
		{"Billete reenviado", "Alex recibe otra copia del billete. La reserva y el horario se mantienen."},
		{"Oferta de cambio", "La compañía ofrece salir a las 13:00. Hasta que se confirme, el grupo conserva su vuelo de las 15:40."},
		{"Reprogramación aprobada", "El grupo de Alex tiene 25 minutos entre el ferry y el cierre de equipaje. El vuelo de Luz sigue a las 15:40."},
		{"Aviso contradictorio", "La agencia indica las 13:50, pero la compañía confirmó las 13:00. La agenda conserva la hora confirmada."},
	}
	items := []M{}
	for i, s := range steps {
		items = append(items, M{"Step": i, "Number": i + 1, "Name": q.t(s.name), "Active": step == i})
	}
	next := (step + 1) % len(steps)
	nextLabel := "Siguiente paso"
	if next == 0 {
		nextLabel = "Volver al inicio del ejemplo"
	}
	legs := []M{}
	for _, b := range sortedLegs(view["bookings"]) {
		clock := legClock(b)
		if clock == "" {
			clock = "—"
		}
		legs = append(legs, M{"Clock": clock, "Title": legName(b), "Kind": q.t(tripKind[str(b["kind"])]), "Facts": q.facts(b, false, nil)})
	}
	var buf bytes.Buffer
	check(exampleTemplate.Execute(&buf, M{
		"Lang": q.Lang, "House": q.App.House, "Title": q.t("Filipinas"),
		"Subtitle": q.t("Viaje ficticio de Filipinas"), "StepsLabel": q.t("Pasos del ejemplo"), "Steps": items,
		"Heading": q.t(steps[step].name), "Story": q.t(steps[step].story), "Buffer": buffer, "Until": q.t("Hasta el cierre de equipaje"),
		"Next": next, "NextLabel": q.t(nextLabel), "Ticket": q.t("Abrir el billete de ferry de ejemplo"),
		"Itinerary": q.t("Itinerario del grupo"), "Legs": legs, "Back": q.t("Volver a TripPanel"),
	}))
	return q.File(buf.Bytes(), "text/html; charset=utf-8", "")
}
