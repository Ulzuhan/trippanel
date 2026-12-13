"use strict";

let planDay = "",
  planMode = "bookings",
  mapOpen = false,
  mapLocationsOpen = false,
  streetMode = false,
  landLoad,
  focusStop = "",
  mapZoom = 1;
let visibleStops = [];
const narrowMap = window.matchMedia("(max-width: 740px)");
function resetMap() {
  focusStop = "";
  mapZoom = 1;
}
function resetPlanner() {
  checklistPatch = null;
  streetMode = false;
  TripStreets.close();
  visibleStops = [];
  planDay = "";
  planMode = "bookings";
  mapOpen = false;
  mapLocationsOpen = false;
  resetMap();
}
function directions(place, label = tr("Cómo llegar")) {
  const destination = place.lat != null && place.lon != null
    ? place.lat + "," + place.lon
    : place.address || place.name;
  if (!destination) return "";
  const url = new URL("https://www.google.com/maps/dir/");
  url.search = new URLSearchParams({ api: "1", destination });
  return `<a class="button" target="_blank" rel="noopener noreferrer" title="${tr("Abrir indicaciones en Google Maps")}" href="${
    esc(url.href)
  }">${esc(label)}</a>`;
}
function planFilter() {
  const bookings = mine
    ? trip.bookings.filter((b) => b.travelers.includes(trip.me))
    : trip.bookings;
  const ideas = mine
    ? trip.ideas.filter((i) => i.owner === trip.me)
    : trip.ideas;
  const preparations = (trip.checklist || []).filter((i) => !mine || i.assignee === trip.me);
  let dates = bookings.flatMap((b) => [b.date, b.arriveDate, b.bagDropDate, b.checkOutDate].filter(Boolean));
  if (planMode === "ideas") dates = ideas.map((i) => i.day);
  if (planMode === "checklist") dates = preparations.map((i) => i.day).filter(Boolean);
  if (planMode === "planned") dates = trip.planned.flatMap(b => [b.date, b.arriveDate, b.checkOutDate].filter(Boolean));
  const days = Array.from(new Set([trip.date, ...dates])).sort();
  const intervals = planMode === "bookings" ? bookings : planMode === "planned" ? trip.planned : [];
  const intervalCalendar = intervals.some(b => (b.kind === "car" || b.kind === "cruise") && (b.arriveDate > b.date || b.portCall?.date > b.date));
  if (planDay && !days.includes(planDay) && !(intervalCalendar && days[0] <= planDay && planDay <= days.at(-1))) planDay = "";
  const items = ideas.filter((i) => !planDay || i.day === planDay);
  const stops = planMode === "bookings"
    ? TripAtlas.bookingStops(bookings, trip.places)
    : items.map((i) => ({
      key: i.id,
      name: i.name,
      day: i.day,
      hour: "",
      type: tr("Idea"),
      lat: i.lat,
      lon: i.lon,
    }));
  visibleStops = TripAtlas.markers(
    TripAtlas.stopsOnDay(stops, planDay),
  );
  return { bookings, ideas: items, days, intervalCalendar, preparations: preparations.filter((i) => !planDay || i.day === planDay) };
}
function coordinatesFields(p) {
  return control(
    "lat",
    tr("Latitud"),
    "number",
    p?.lat ?? "",
    false,
    'min="-90" max="90" step="any"',
  ) +
    control(
      "lon",
      tr("Longitud"),
      "number",
      p?.lon ?? "",
      false,
      'min="-180" max="180" step="any"',
    );
}
function parseCoordinates(data) {
  if (Boolean(data.lat) !== Boolean(data.lon)) {
    throw new Error(tr("Completa ambas coordenadas o deja las dos vacías."));
  }
  return {
    lat: data.lat === "" ? null : Number(data.lat),
    lon: data.lon === "" ? null : Number(data.lon),
  };
}
function placeDialog(key) {
  const [id, slot] = key.split("/");
  const b = trip.bookings.find((x) => x.id === id);
  const p = trip.places[id]?.[slot];
  modal(
    tr("Ubicar {place}", { place: b[slot] }),
    form(
      "place",
      `<input type="hidden" name="key" value="${
        esc(key)
      }"><input type="hidden" name="version" value="${
        p?.version ?? 0
      }"><p class="full">${tr("Las coordenadas son visibles para quienes tienen acceso a esta reserva. Deja ambos campos vacíos para quitar el punto.")}</p>` +
        coordinatesFields(p),
      tr("Guardar ubicación"),
    ),
  );
}
function ideaDialog(id) {
  const i = trip.ideas.find((i) => i.id === id);
  const key = i?.id || crypto.randomUUID();
  modal(
    i ? tr("Editar idea") : tr("Nueva idea"),
    form(
      "idea",
      `<input type="hidden" name="id" value="${
        esc(key)
      }"><input type="hidden" name="version" value="${i?.version ?? 0}">` +
        control("name", tr("Lugar o plan"), "text", i?.name || "", true) +
        control(
          "day",
          tr("Día de la idea"),
          "date",
          i?.day || planDay || trip.date,
          true,
        ) +
        `<label class="full">${tr("Nota")}<textarea name="note" maxlength="1000">${
          esc(i?.note)
        }</textarea></label>` +
        `<details class="full options"><summary>${tr("Añadir ubicación al mapa")}</summary>
        <div class="form-grid">${coordinatesFields(i)}</div></details>` +
        `<label class="check full"><input type="checkbox" name="shared" ${
          i?.shared ? "checked" : ""
        }>${tr("Compartir con todo el grupo")}</label>` +
        (i?.votesYes || i?.votesNo ? '<p class="full">' + tr("Si modificas este plan, el grupo volverá a votar sobre la nueva versión.") + "</p>" : ""),
      tr("Guardar idea"),
    ) + (i ? button("remove-idea", tr("Eliminar idea"), "text-btn", id) : ""),
  );
}
function ideaBallot(idea) {
  if (!idea.shared) return "";
  const totals = `<p>${tr("Me apunto")} · ${idea.votesYes} &nbsp; ${tr("Paso")} · ${idea.votesNo}</p>`;
  if (me().role === "viewer") return totals;
  return totals + `<label>${tr("Mi voto")}<select data-idea-vote="${esc(idea.id)}" data-version="${idea.version}"
    data-previous="${esc(idea.myVote)}" aria-label="${tr("Mi voto sobre {name}", { name: esc(idea.name) })}">
    <option value="">${tr("Sin votar")}</option><option value="yes" ${idea.myVote === "yes" ? "selected" : ""}>${tr("Me apunto")}</option>
    <option value="no" ${idea.myVote === "no" ? "selected" : ""}>${tr("Paso")}</option></select></label>`;
}
function ideaList(ideas) {
  const rows = ideas.map((i) =>
    `<article class="change"><small>${esc(longDate(i.day))} · ${
      i.shared ? tr("Compartida por {name}", { name: esc(nameOf(i.owner)) }) : tr("Privada")
    }</small><h3>${esc(i.name)}</h3>${
      i.note ? `<p>${esc(i.note)}</p>` : ""
    }${ideaBallot(i)}<div class="actions">${
      directions({ name: i.name, lat: i.lat, lon: i.lon })
    }${
      i.owner === trip.me ? button("edit-idea", tr("Editar idea"), "", i.id) : ""
    }</div></article>`
  ).join("");
  const writable = me().role !== "viewer";
  return (writable ? button("edit-idea", tr("Nueva idea"), "primary") : "") +
    (rows || '<p class="empty">' + tr("Aún no hay ideas en esta vista.") + "</p>") +
    (writable ? `<details class="options"><summary>${tr("Recuperar una idea sin conexión")}</summary>
      <p>${tr("Elige el JSON que guardaste al editar la idea en la copia HTML.")}</p>${button("import-idea", tr("Importar idea editada"))}</details>` : "");
}
async function importIdeaFile(file) {
  if (!file?.size || file.size > 24 * 1024) throw new Error(tr("Selecciona un archivo de idea de hasta 24 KiB."));
  let patch;
  try { patch = JSON.parse(await file.text()); } catch { throw new Error(tr("El archivo de idea debe ser JSON.")); }
  if (patch?.format !== "trippanel-idea-v1" || patch.trip !== trip?.id || patch.member !== trip.me) {
    throw new Error(tr("Selecciona un cambio de idea de este viaje y perfil."));
  }
  return reviewIdeaChanges(patch);
}

async function reviewIdeaChanges(patch) {
  const id = trip.id;
  const source = dialog.querySelector("form");
  const review = await api(route("/ideas/review"), { patch });
  if (trip?.id !== id || !dialog.open || !source?.isConnected) return;
  const labels = { name: tr("Lugar o plan"), day: tr("Día"), note: tr("Nota"), point: tr("Coordenadas") };
  const show = value => esc(Array.isArray(value) ? value.join(", ") : value || tr("Sin indicar"));
  const rows = review.changes.map(c => `<fieldset class="full"><legend>${labels[c.field]}</legend>
    <p>${tr("En el viaje")} · ${show(c.current)}</p><p>${tr("En el archivo")} · ${show(c.edited)}</p>${c.conflict
      ? `<label>${tr("Elegir valor de {field}", { field: labels[c.field] })}<select name="${c.field}" required><option value="">${tr("Elige qué conservar")}</option>
        <option value="trip">${tr("Mantener el del viaje")}</option><option value="file">${tr("Usar el del archivo")}</option></select></label>` : ""}</fieldset>`).join("");
  const headline = "<h3>" + esc(review.name) + "</h3><p>" +
    (review.new ? tr("Se creará como idea personal.") : review.shared ? tr("Compartida con el grupo.") : tr("Idea personal.")) + "</p>";
  const content = rows ? form("idea-apply", rows + (review.shared
    ? "<p>" + tr("Si cambias el plan compartido, se reiniciarán sus votos.") + "</p>" : ""), tr("Aplicar cambios revisados"))
    : "<p>" + tr("El viaje ya contiene estos valores.") + "</p>";
  modal(tr("Revisar idea editada"), headline + content);
  const reviewForm = dialog.querySelector("form");
  if (reviewForm) reviewForm.ideaReview = { patch, version: review.version };
}
function dayRoutePoints() {
  const bookings = mine ? trip.bookings.filter(b => b.travelers.includes(trip.me)) : trip.bookings;
  const ideas = (mine ? trip.ideas.filter(i => i.owner === trip.me) : trip.ideas)
    .map(i => ({ key: "idea/" + i.id, type: "Idea", name: i.name, day: i.day, lat: i.lat, lon: i.lon }));
  const revisions = new Map(bookings.map(b => [b.id, b.revision]));
  return TripAtlas.bookingStops(bookings, trip.places)
    .map(p => ({ ...p, revision: revisions.get(p.booking) })).concat(ideas);
}
function dayRouteDialog() {
  const endpoint = route("/day-route/driving");
  const driving = trip.routingAvailable && me().role !== "viewer" ? (day, stops) => api(endpoint, {
    day, stops: stops.map(({ key, lat, lon, revision }) => ({ key, lat, lon, revision })),
  }) : null;
  modal(tr("Ordenar paradas"), '<div id="day-route"></div>');
  TripDayRoute.mount(dialog.querySelector("#day-route"), dayRoutePoints(), planDay, driving, trip.connections);
}
function mapPanel() {
  if (narrowMap.matches && !mapOpen) return "";
  const showable = visibleStops.filter(s => s.number !== null);
  const withoutLocation = visibleStops.filter(s => s.number === null);
  const rows = stops => stops.map((s) =>
    `<li><div><strong>${s.number !== null ? s.number + ". " : ""}${
      esc(s.name)
    }</strong><small>${
      esc(
        [s.type, s.hour, s.number === null ? tr("Sin coordenadas") : ""].filter(
          Boolean,
        ).join(" · "),
      )
    }</small></div><div class="map-links">${
      s.number !== null
        ? button("focus-stop", tr("Centrar"), "text-btn", s.key)
        : ""
    }${
      s.editable && me().role !== "viewer"
        ? button(
          "edit-place",
          s.number === null ? tr("Ubicar") : tr("Editar punto"),
          "text-btn",
          s.editKey || s.key,
        )
        : ""
    }</div></li>`
  ).join("");
  let mapContent = '<p class="empty">' + tr("Las paradas con coordenadas aparecerán en el mapa.") + "</p>";
  if (showable.length && streetMode && trip.streetMap) {
    mapContent = '<div id="street-holder"></div><small id="street-status" role="status"></small><div class="actions map-tools">' +
      button("fit-map", tr("Ver todos los puntos")) + button("street-toggle", tr("Volver al mapa sin conexión")) + "</div>";
  } else if (showable.length) {
    mapContent = '<canvas class="trip-map" id="trip-map" role="img" aria-label="' + tr("Paradas numeradas en el mapa. Consulta la lista inferior.") + '"></canvas><small id="map-status">' + tr("Cartografía de Natural Earth · líneas entre paradas") + '</small><div class="actions map-tools">' +
      button("zoom-map", tr("Acercar"), "", "in") + button("zoom-map", tr("Alejar"), "", "out") +
      button("fit-map", tr("Ver todos los puntos")) + "</div>";
    if (trip.streetMap) {
      mapContent += '<div class="streets-choice">' + button("street-toggle", tr("Mostrar calles")) +
        "<small>" + tr("Al abrirlo, {host} recibe tu IP y la zona visible del mapa.", { host: esc(trip.streetMap.host) }) + "</small></div>";
    }
  }
  const sameDay = new Set();
  const canRoute = dayRoutePoints().some(p => {
    if (p.lat == null || p.lon == null || (planDay && p.day !== planDay)) return false;
    if (sameDay.has(p.day)) return true;
    sameDay.add(p.day);
    return false;
  });
  const locationsLabel = me().role !== "viewer" && withoutLocation.some(s => s.editable)
    ? tr("Añadir ubicaciones") : tr("Paradas sin ubicación");
  const locations = withoutLocation.length
    ? `<details class="map-unlocated" data-trip="${esc(trip.id)}"${mapLocationsOpen ? " open" : ""}><summary id="add-map-locations">${locationsLabel}</summary><ol class="map-stops">${rows(withoutLocation)}</ol></details>`
    : "";
  const ordering = canRoute ? button("day-route", tr("Ordenar paradas"), "text-btn")
    : `<p class="metadata">${tr("Para ordenar las paradas, ubica dos del mismo día.")}</p>`;
  return `<section class="panel map-panel"><h2>${tr("Mapa del viaje")}</h2>${mapContent}${
    showable.length ? `<ol class="map-stops">${rows(showable)}</ol>` : ""
  }${locations}${ordering}</section>`;
}
async function drawMap() {
  const holder = document.querySelector("#street-holder");
  if (holder && streetMode && trip?.streetMap) {
    await TripStreets.draw(holder, visibleStops, trip.streetMap);
    return;
  }
  TripStreets.close();
  const canvas = document.querySelector("#trip-map");
  if (!canvas) return;
  const stops = visibleStops;
  if (!landLoad) {
    landLoad = fetch("/land.json").then((r) => {
      if (!r.ok) throw new Error();
      return r.json();
    }).then(TripAtlas.prepare);
  }
  let land;
  try {
    land = await landLoad;
  } catch {
    landLoad = null;
    land = [];
    if (canvas.isConnected) {
      document.querySelector("#map-status").textContent =
        tr("Fondo cartográfico no disponible. Las paradas conservan su posición.");
    }
  }
  if (canvas.isConnected) {
    TripAtlas.draw(canvas, stops, land, {
      focus: stops.find((s) => s.key === focusStop),
      zoom: mapZoom,
    });
  }
}
const estimateSources = {
  osrm: tr("Motor de rutas propio · coche"),
  provider: tr("Proveedor del traslado"),
  map: tr("Consulta de un mapa"),
  personal: tr("Estimación de un viajero"),
};
function connectionDetail(c) {
  return c.minimum === null
    ? tr("Duración del traslado pendiente.")
    : tr("Traslado de {range} min · {source}.", {
      range: c.minimum === c.maximum ? c.minimum : c.minimum + "–" + c.maximum,
      source: estimateSources[c.source],
    });
}
function connectionGap(c) {
  const b = trip.bookings.find((item) => item.id === c.departing);
  const time = esc(spanText(c.gross < 0 ? -c.gross : c.gross));
  const duration = c.impact && c.gross <= 0 ? "" :
    c.gross < 0
      ? (b.bagDropCloses
        ? tr("Llegas {time} después del cierre de equipaje", { time })
        : tr("Llegas {time} después de la salida", { time }))
      : (b.bagDropCloses
        ? tr("{time} de margen hasta el cierre de equipaje", { time })
        : tr("{time} de margen hasta la salida", { time }));
  const impact = c.impact ? `<strong class="impact worse">${esc(c.impact)}</strong>` : "";
  return `${impact}${duration ? "<strong>" + duration + "</strong>" : ""}
  <small>${esc(connectionDetail(c))}${c.margin ? " " + esc(c.margin) + "." : ""}</small>${
    me().role === "viewer" || (c.gross <= 0 && c.minimum === null) ? "" : button(
      "estimate",
      c.minimum === null ? tr("Estimar traslado") : tr("Editar estimación"),
      "text-btn",
      b.id,
    )
  }`;
}
function connectionCards(bookingId) {
  return trip.connections.filter(c => c.departing === bookingId || c.arriving === bookingId).map((c) => {
    const a = trip.bookings.find((b) => b.id === c.arriving);
    const b = trip.bookings.find((b) => b.id === c.departing);
    const when = { date: esc(shortDate(c.day, true)), time: esc(b.bagDropCloses || b.depart) };
    const cutoff = b.bagDropCloses
      ? tr("Cierre de equipaje el {date} a las {time}.", when)
      : tr("Salida el {date} a las {time}.", when);
    const travelers = a.travelers.filter(id => b.travelers.includes(id)).map(nameOf);
    const sameTicket = a.multiLeg?.id && a.multiLeg.id === b.multiLeg?.id;
    const recorded = sameTicket
      ? tr("Tramos guardados en un mismo billete.")
      : tr("Tramos guardados en reservas distintas.");
    return `<section class="notice"><h3>${tr("Mi conexión")} · ${esc(b.from)}</h3>
      <p>${tr("Llegada a {place} el {date} a las {time}.", {
      place: esc(a.to),
      date: esc(shortDate(a.arriveDate || a.date, true)),
      time: esc(a.arrive),
    })}
      ${cutoff}</p>
      <p>${esc(tr("Viajeros"))} · ${esc(listText(travelers))}</p>
      <div class="plan-gap">${connectionGap(c)}</div>
      <p>${recorded} ${tr("Pregunta al operador si te ofrece otra salida en caso de perder la conexión.")}</p>
      </section>`;
  }).join("");
}
function estimateDialog(id) {
  const c = trip.connections.find((item) => item.departing === id);
  if (!c) throw new Error(tr("La conexión ha cambiado. Vuelve a abrir el viaje."));
  const start = trip.places[c.arriving]?.to;
  const end = trip.places[c.departing]?.from;
  const routerControl = trip.routingAvailable
    ? (start?.lat != null && end?.lat != null
      ? button("driving-preview", tr("Calcular en coche con el motor de rutas")) +
        '<div id="driving-result" role="status"></div>'
      : "<p>" + tr("Ubica la llegada y la siguiente salida en el mapa para calcular el traslado en coche.") + "</p>")
    : "";
  const limits = 'min="0" max="1440" step="1"';
  const options = Object.entries(estimateSources).map(([key, label]) =>
    `<option value="${key}" ${
      key === c.source ? "selected" : ""
    }>${label}</option>`
  ).join("");
  modal(
    tr("Estimar el traslado"),
    `<p>${tr("Indica cuántos minutos necesitas desde la llegada hasta la siguiente salida o cierre de equipaje. Si tienes una sola cifra, repítela en ambos campos. La estimación se comparte con quienes hacen esta conexión.")}</p>${routerControl}` +
      form(
        "estimate",
        `<input type="hidden" name="arriving" value="${
          esc(c.arriving)
        }"><input type="hidden" name="departing" value="${
          esc(c.departing)
        }"><input type="hidden" name="version" value="${c.version}">` +
          control(
            "minimum",
            tr("Mínimo (min)"),
            "number",
            c.minimum ?? "",
            true,
            limits,
          ) +
          control(
            "maximum",
            tr("Máximo (min)"),
            "number",
            c.maximum ?? "",
            true,
            limits,
          ) +
          `<label><span id="estimate-source-label">${tr("Fuente de la estimación")}</span><select name="source" aria-labelledby="estimate-source-label" required><option value="">${tr("Selecciona la fuente")}</option>${options}</select></label>`,
        tr("Guardar estimación"),
      ) +
      (c.minimum === null
        ? ""
        : button("clear-estimate", tr("Quitar estimación"), "text-btn")),
  );
}
async function previewDriving() {
  const form = dialog.querySelector('form[data-form="estimate"]');
  const result = dialog.querySelector("#driving-result");
  result.textContent = tr("Calculando la ruta en coche…");
  const { arriving, departing } = form.elements;
  try {
    const estimate = await api(
      route(`/connections/${arriving.value}/${departing.value}/driving`),
    );
    if (!result.isConnected) return;
    const km = (estimate.metres / 1000).toLocaleString(TripI18n.locale(), {
      maximumFractionDigits: 1,
    });
    result.innerHTML =
      `<p><strong>${tr("{minutes} min en coche · {km} km", { minutes: estimate.minutes, km: esc(km) })}</strong></p>
      <p>${
        tr("Datos del mapa · {dataset}. Añade tiempo para salir del muelle o llegar al mostrador. El cálculo usa el mapa cargado, sin tráfico en directo.", { dataset: esc(estimate.dataset) })
      }</p>` +
      (estimate.openStreetMap
        ? '<p><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a></p>'
        : "") +
      button(
        "use-driving",
        tr("Usar este tiempo"),
        "text-btn",
        String(estimate.minutes),
      );
  } catch (error) {
    result.textContent = error.message;
  }
}
// Agenda de Viaje. En «Todo el grupo» cada persona es una columna, como en un horario;
// el margen de tu conexión se dibuja entre los dos tramos.
function planRows(rows) {
  const people = !mine && trip.members.length > 1 && trip.members.length <= 6 ? trip.members : [];
  const waiting = new Map(
    trip.changes.filter((c) => c.kind === "proposal" && c.status === "pending").map((c) => [c.booking, c]),
  );
  const head = people.length
    ? `<div class="who-head" aria-hidden="true">${
      people.map((p) => `<span${p.id === trip.me ? ' class="me"' : ""} title="${esc(p.name)}">${esc(p.name)}</span>`).join("")
    }</div>`
    : "";
  let last = "";
  return `<div class="plan${people.length ? " matrix" : ""}">${head}${
    rows.map((r) => {
      const day = last !== r.day ? `<p class="days">${esc(longDate(r.day))}</p>` : "";
      last = r.day;
      const link = !r.arrival && !r.ongoing &&
        trip.connections.find((c) => c.departing === r.b.id && (!planDay || c.day === r.day));
      const gap = link
        ? `<div class="plan-gap"><span>${tr("Tu conexión en {place}", { place: esc(r.b.from) })}</span>${connectionGap(link)}</div>`
        : "";
      const change = waiting.get(r.b.id);
      const flag = change
        ? `<span class="pill amber">${
          change.patch.depart
            ? tr("Cambio por revisar: {label} a las {time}", {
              label: esc(TripAtlas.timeLabels(r.b.kind).depart.toLowerCase()),
              time: esc(change.patch.depart),
            })
            : tr("Cambio por revisar")
        }</span>`
        : "";
      const who = people.length
        ? `<span class="who" aria-hidden="true">${
          people.map((p) => `<i${r.b.travelers.includes(p.id) ? ' class="on"' : ""}></i>`).join("")
        }</span>`
        : "";
      const facts = esc([...r.before, r.arriveNote].filter(Boolean).join(" · "));
      return `${day}${gap}<div class="row"><time>${
        esc(r.time || "—")
      }</time><div class="row-body"><h3>${esc(r.title)}</h3><small>${facts}<span class="names">${
        facts && r.travelers ? " · " : ""
      }${esc(r.travelers)}</span></small>${flag}</div>${who}${
        button("detail", tr("Ver"), "text-btn", r.b.id, { name: bookingActionName(r.title, r.day) })
      }</div>`;
    }).join("")
  }</div>`;
}
function unresolved() {
  const onDay = (b) => !planDay || b.date === planDay || b.arriveDate === planDay || b.bagDropDate === planDay;
  const waiting = trip.changes.map((c) => [c, trip.bookings.find((b) => b.id === c.booking)])
    .filter(([c, b]) =>
      c.kind === "proposal" && c.status === "pending" && b &&
      (!mine || b.travelers.includes(trip.me)) && onDay(b)
    );
  const gaps = trip.gaps.filter((g) =>
    (!mine || g.travelers.includes(trip.me)) &&
    (!planDay ||
      (g.start <= planDay &&
        (g.kind === "lodging" ? planDay < g.end : planDay <= g.end)))
  );
  const items = [];
  if (waiting.length) {
    items.push(`<li><strong>${
      trn(waiting.length, "1 cambio por revisar", "{n} cambios por revisar")
    }</strong>${
      waiting.slice(0, 3).map(([c, b]) => `<span>${esc(titleOf(b))}: ${changeDiff(c, b)}</span>`).join("")
    }${button("tab", tr("Ver cambios por revisar"), "text-btn", "Cambios")}</li>`);
  }
  for (const g of gaps) {
    const lodging = g.kind === "lodging";
    items.push(`<li><strong>${lodging ? tr("Revisar alojamiento") : tr("Revisar traslado")}</strong><span>${
      esc(
        lodging
          ? tr("Noches del {start} hasta la salida del {end}", { start: shortDate(g.start), end: shortDate(g.end) })
          : g.from + " → " + g.to + " · " + shortDate(g.end),
      )
    }</span><small>${
      esc(g.travelers.filter((id) => !mine || id === trip.me).map(nameOf).join(", "))
    }</small>${
      me().role !== "viewer"
        ? button("fill-gap", lodging ? tr("Añadir estancia") : tr("Añadir traslado"), "text-btn", String(trip.gaps.indexOf(g)))
        : ""
    }</li>`);
  }
  return items.length
    ? `<section class="panel"><h2>${tr("Por resolver")}</h2><ul class="todo">${items.join("")}</ul></section>`
    : "";
}
function plannedList() {
  const visibleIds = new Set(trip.planned.map(b => b.id));
  const items = trip.planned.filter(b => !planDay || b.date === planDay || b.arriveDate === planDay ||
    inProgress(b, planDay, visibleIds))
    .sort((a, b) => a.date.localeCompare(b.date) || hourOf(a).localeCompare(hourOf(b)));
  return items.map(b => `<article class="change"><small>${esc([types[b.kind], legLabel(b), longDate(b.date)].filter(Boolean).join(" · "))}</small>
    <h3>${esc(titleOf(b))}</h3><p>${esc([hourOf(b), b.flightNumber || b.trainNumber || b.ship, b.arrive && TripAtlas.timeLabels(b.kind).arrive + " " +
      [b.arriveDate && shortDate(b.arriveDate), b.arrive].filter(Boolean).join(" "), b.checkOutDate && tr("Salida {date}", { date: shortDate(b.checkOutDate) })].filter(Boolean).join(" · "))}</p>
    <div class="actions">${me().role !== "viewer" ? button("confirm-planned", tr("Confirmar reserva"), "", b.id) : ""}
    ${me().role === "reviewer" ? button("discard-planned", tr("Quitar del plan"), "text-btn", b.id) : ""}</div></article>`).join("") ||
    '<p class="empty">' + tr("No hay tramos previstos para este día.") + "</p>";
}
function journey() {
  if (!trip.checklist && planMode === "checklist") planMode = "bookings";
  if (!trip.planned?.length && planMode === "planned") planMode = "bookings";
  const { bookings, ideas, days, intervalCalendar, preparations } = planFilter();
  const lists = planMode === "checklist";
  const proposed = planMode === "planned";
  const personalLabel = lists ? tr("Mis tareas y equipaje") : planMode === "ideas" ? tr("Mis ideas") : tr("Mis reservas");
  const groupLabel = lists ? tr("Preparativos del grupo") : planMode === "ideas" ? tr("Todas las ideas visibles") : tr("Todo el grupo");
  const channels = trip.channels;
  const dateOptions = days.map((day) =>
    `<option value="${esc(day)}" ${day === planDay ? "selected" : ""}>${
      esc(longDate(day))
    }</option>`
  ).join("");
  return `<div class="layout"><section class="panel"><div class="section-head"><h2>${
    proposed ? tr("Itinerario por confirmar") : lists ? tr("Preparativos del viaje") : planMode === "ideas" ? tr("Ideas del viaje") : tr("Agenda de reservas")
  }</h2>${planMode === "bookings" ? button("directory", tr("Reservas y billetes")) : ""}</div>
  <div class="planner-controls"><div class="toggle" role="group" aria-label="${tr("Contenido de la agenda")}">${
    button(
      "plan-mode",
      tr("Confirmado"),
      planMode === "bookings" ? "active" : "",
      "bookings",
      { pressed: planMode === "bookings" },
    )
  }${
    button("plan-mode", tr("Ideas"), planMode === "ideas" ? "active" : "", "ideas", { pressed: planMode === "ideas" })
  }${
    trip.planned?.length ? button("plan-mode", tr("Por confirmar ({n})", { n: trip.planned.length }), proposed ? "active" : "", "planned", { pressed: proposed }) : ""
  }${
    trip.checklist ? button("plan-mode", tr("Preparativos"), lists ? "active" : "", "checklist", { pressed: lists }) : ""
  }</div></div><div class="planner-controls"><div class="toggle" role="group" aria-label="${tr("A quién mostrar")}" ${proposed ? "hidden" : ""}>${
    button("filter", personalLabel, mine ? "active" : "", "mine", { pressed: mine }) +
      button("filter", groupLabel, mine ? "" : "active", "all", { pressed: !mine })
  }</div><label>${tr("Día del viaje")}${
    intervalCalendar ? `<input id="plan-day" type="date" min="${esc(days[0])}" max="${esc(days.at(-1))}" value="${esc(planDay)}">` :
      `<select id="plan-day"><option value="">${tr("Todos los días")}</option>${dateOptions}</select>`
  }</label>${intervalCalendar && planDay ? button("all-days", tr("Todos los días"), "text-btn") : ""}${
    narrowMap.matches && !lists && !proposed
      ? button("toggle-map", mapOpen ? tr("Ocultar mapa") : tr("Mostrar mapa"))
      : ""
  }</div>${
    planDay && !proposed ? button("notes-day", tr("Notas de este día"), "text-btn", planDay) : ""
  }${
    proposed ? plannedList() : lists ? checklistPanel(preparations) : planMode === "ideas"
      ? ideaList(ideas) + (mine && !ideas.length ? button("filter", tr("Ver todas las ideas visibles"), "text-btn", "all") : "")
      : agenda(bookings, planDay, planRows)
  }</section><aside class="stack">${
    planMode === "bookings" ? unresolved() : ""
  }${lists || proposed ? "" : mapPanel()}${peopleCard()}<section class="panel"><h2>${tr("Preparación del viaje")}</h2><div class="tools-list">${
    button("notes-page", tr("Notas del viaje"))
  }${
    trip.costs ? button("costs", tr("Costes del viaje"), "", me().role === "viewer" ? "shared" : "personal") : ""
  }${
    button("offline", tr("Guardar copia")) + (trip.owner ? "" : button("duplicate-trip", tr("Duplicar viaje")))
  }</div></section><details class="panel travel-preferences"><summary id="trip-preferences">${tr("Preferencias e integraciones")}</summary>
  <div class="tools-list">${button("emails", tr("Mis avisos por correo"))}${
    channels?.email === false ? `<p class="metadata">${tr("El correo de salida no está configurado.")}</p>` : ""
  }${button("device-push", tr("Avisos en este dispositivo"))}${
    channels?.push === false ? `<p class="metadata">${tr("Web Push está desactivado en esta instalación.")}</p>`
      : !supportsPush() ? `<p class="metadata">${tr("Este navegador requiere añadir TripPanel a la pantalla de inicio o usar un navegador con Web Push.")}</p>` : ""
  }${button("assistant", tr("Conectar un asistente"))}</div></details></aside></div>`;
}
narrowMap.addEventListener("change", () => {
  if (trip && tab === "Viaje") renderKeepingFocus();
});
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(drawMap, 100);
});
