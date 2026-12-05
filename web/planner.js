"use strict";

let planDay = "",
  planMode = "bookings",
  mapOpen = false,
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
  resetMap();
}
function directions(place, label = "Cómo llegar") {
  const destination = place.lat != null && place.lon != null
    ? place.lat + "," + place.lon
    : place.address || place.name;
  if (!destination) return "";
  const url = new URL("https://www.google.com/maps/dir/");
  url.search = new URLSearchParams({ api: "1", destination });
  return `<a class="button" target="_blank" rel="noopener noreferrer" title="Abrir indicaciones en Google Maps" href="${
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
  let dates = bookings.flatMap((b) => [b.date, b.arriveDate, b.checkOutDate].filter(Boolean));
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
      type: "Idea",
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
    "Latitud",
    "number",
    p?.lat ?? "",
    false,
    'min="-90" max="90" step="any"',
  ) +
    control(
      "lon",
      "Longitud",
      "number",
      p?.lon ?? "",
      false,
      'min="-180" max="180" step="any"',
    );
}
function parseCoordinates(data) {
  if (Boolean(data.lat) !== Boolean(data.lon)) {
    throw new Error("Completa ambas coordenadas o deja las dos vacías.");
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
    "Ubicar " + b[slot],
    form(
      "place",
      `<input type="hidden" name="key" value="${
        esc(key)
      }"><input type="hidden" name="version" value="${
        p?.version ?? 0
      }"><p class="full">Las coordenadas son visibles para quienes tienen acceso a esta reserva. Deja ambos campos vacíos para quitar el punto.</p>` +
        coordinatesFields(p),
      "Guardar ubicación",
    ),
  );
}
function ideaDialog(id) {
  const i = trip.ideas.find((i) => i.id === id);
  const key = i?.id || crypto.randomUUID();
  modal(
    i ? "Editar idea" : "Nueva idea",
    form(
      "idea",
      `<input type="hidden" name="id" value="${
        esc(key)
      }"><input type="hidden" name="version" value="${i?.version ?? 0}">` +
        control("name", "Lugar o plan", "text", i?.name || "", true) +
        control(
          "day",
          "Día de la idea",
          "date",
          i?.day || planDay || trip.date,
          true,
        ) +
        `<label class="full">Nota<textarea name="note" maxlength="1000">${
          esc(i?.note)
        }</textarea></label>` + coordinatesFields(i) +
        `<label class="check full"><input type="checkbox" name="shared" ${
          i?.shared ? "checked" : ""
        }>Compartir con todo el grupo</label>` +
        (i?.votesYes || i?.votesNo ? '<p class="full">Si modificas este plan, el grupo volverá a votar sobre la nueva versión.</p>' : ""),
      "Guardar idea",
    ) + (i ? button("remove-idea", "Eliminar idea", "text-btn", id) : ""),
  );
}
function ideaBallot(idea) {
  if (!idea.shared) return "";
  const totals = `<p>Me apunto · ${idea.votesYes} &nbsp; Paso · ${idea.votesNo}</p>`;
  if (me().role === "viewer") return totals;
  return totals + `<label>Mi voto<select data-idea-vote="${esc(idea.id)}" data-version="${idea.version}"
    data-previous="${esc(idea.myVote)}" aria-label="Mi voto sobre ${esc(idea.name)}">
    <option value="">Sin votar</option><option value="yes" ${idea.myVote === "yes" ? "selected" : ""}>Me apunto</option>
    <option value="no" ${idea.myVote === "no" ? "selected" : ""}>Paso</option></select></label>`;
}
function ideaList(ideas) {
  const rows = ideas.map((i) =>
    `<article class="change"><small>${esc(longDate(i.day))} · ${
      i.shared ? "Compartida por " + esc(nameOf(i.owner)) : "Privada"
    }</small><h3>${esc(i.name)}</h3>${
      i.note ? `<p>${esc(i.note)}</p>` : ""
    }${ideaBallot(i)}<div class="actions">${
      directions({ name: i.name, lat: i.lat, lon: i.lon })
    }${
      i.owner === trip.me ? button("edit-idea", "Editar idea", "", i.id) : ""
    }</div></article>`
  ).join("");
  return (me().role !== "viewer" ? button("edit-idea", "Nueva idea") + button("import-idea", "Importar idea editada") : "") +
    (rows || '<p class="empty">Aún no hay ideas en esta vista.</p>');
}
async function importIdeaFile(file) {
  if (!file?.size || file.size > 24 * 1024) throw new Error("Selecciona un archivo de idea de hasta 24 KiB.");
  let patch;
  try { patch = JSON.parse(await file.text()); } catch { throw new Error("El archivo de idea debe ser JSON."); }
  if (patch?.format !== "trippanel-idea-v1" || patch.trip !== trip?.id || patch.member !== trip.me) {
    throw new Error("Selecciona un cambio de idea de este viaje y perfil.");
  }
  return reviewIdeaChanges(patch);
}

async function reviewIdeaChanges(patch) {
  const id = trip.id;
  const source = dialog.querySelector("form");
  const review = await api(route("/ideas/review"), { patch });
  if (trip?.id !== id || !dialog.open || !source?.isConnected) return;
  const labels = { name: "Lugar o plan", day: "Día", note: "Nota", point: "Coordenadas" };
  const show = value => esc(Array.isArray(value) ? value.join(", ") : value || "Sin indicar");
  const rows = review.changes.map(c => `<fieldset class="full"><legend>${labels[c.field]}</legend>
    <p>En el viaje · ${show(c.current)}</p><p>En el archivo · ${show(c.edited)}</p>${c.conflict
      ? `<label>Elegir valor de ${labels[c.field]}<select name="${c.field}" required><option value="">Elige qué conservar</option>
        <option value="trip">Mantener el del viaje</option><option value="file">Usar el del archivo</option></select></label>` : ""}</fieldset>`).join("");
  const headline = "<h3>" + esc(review.name) + "</h3><p>" +
    (review.new ? "Se creará como idea personal." : review.shared ? "Compartida con el grupo." : "Idea personal.") + "</p>";
  const content = rows ? form("idea-apply", rows + (review.shared
    ? "<p>Si cambias el plan compartido, se reiniciarán sus votos.</p>" : ""), "Aplicar cambios revisados")
    : "<p>El viaje ya contiene estos valores.</p>";
  modal("Revisar idea editada", headline + content);
  const reviewForm = dialog.querySelector("form");
  if (reviewForm) reviewForm.ideaReview = { patch, version: review.version };
}
function dayRouteDialog() {
  const bookings = mine ? trip.bookings.filter(b => b.travelers.includes(trip.me)) : trip.bookings;
  const ideas = (mine ? trip.ideas.filter(i => i.owner === trip.me) : trip.ideas)
    .map(i => ({ key: "idea/" + i.id, type: "Idea", name: i.name, day: i.day, lat: i.lat, lon: i.lon }));
  const revisions = new Map(bookings.map(b => [b.id, b.revision]));
  const points = TripAtlas.bookingStops(bookings, trip.places)
    .map(p => ({ ...p, revision: revisions.get(p.booking) })).concat(ideas);
  const endpoint = route("/day-route/driving");
  const driving = trip.routingAvailable && me().role !== "viewer" ? (day, stops) => api(endpoint, {
    day, stops: stops.map(({ key, lat, lon, revision }) => ({ key, lat, lon, revision })),
  }) : null;
  modal("Ordenar paradas", '<div id="day-route"></div>');
  TripDayRoute.mount(dialog.querySelector("#day-route"), points, planDay, driving, trip.connections);
}
function mapPanel() {
  if (narrowMap.matches && !mapOpen) return "";
  const points = visibleStops.some((s) => s.number !== null);
  const list = visibleStops.map((s) =>
    `<li><div><strong>${s.number !== null ? s.number + ". " : ""}${
      esc(s.name)
    }</strong><small>${
      esc(
        [s.type, s.hour, s.number === null ? "Sin coordenadas" : ""].filter(
          Boolean,
        ).join(" · "),
      )
    }</small></div><div class="map-links">${
      s.number !== null
        ? button("focus-stop", "Centrar", "text-btn", s.key)
        : ""
    }${
      s.editable && me().role !== "viewer"
        ? button(
          "edit-place",
          s.number === null ? "Ubicar" : "Editar punto",
          "text-btn",
          s.key,
        )
        : ""
    }</div></li>`
  ).join("");
  let mapContent = '<p class="empty">Las paradas con coordenadas aparecerán en el mapa.</p>';
  if (points && streetMode && trip.streetMap) {
    mapContent = '<div id="street-holder"></div><small id="street-status" role="status"></small><div class="actions map-tools">' +
      button("fit-map", "Ver todos los puntos") + button("street-toggle", "Volver al mapa sin conexión") + "</div>";
  } else if (points) {
    mapContent = '<canvas class="trip-map" id="trip-map" role="img" aria-label="Paradas numeradas en el mapa. Consulta la lista inferior."></canvas><small id="map-status">Cartografía de Natural Earth · líneas entre paradas</small><div class="actions map-tools">' +
      button("zoom-map", "Acercar", "", "in") + button("zoom-map", "Alejar", "", "out") +
      button("fit-map", "Ver todos los puntos") + "</div>";
    if (trip.streetMap) {
      mapContent += '<div class="streets-choice">' + button("street-toggle", "Mostrar calles") +
        '<small>Al abrirlo, ' + esc(trip.streetMap.host) + ' recibe tu IP y la zona visible del mapa.</small></div>';
    }
  }
  return `<section class="panel map-panel"><h2>Mapa del viaje</h2>${mapContent}<ol class="map-stops">${list}</ol></section>`;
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
        "Fondo cartográfico no disponible. Las paradas conservan su posición.";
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
  osrm: "Motor de rutas propio · coche",
  provider: "Proveedor del traslado",
  map: "Consulta de un mapa",
  personal: "Estimación de un viajero",
};
function connectionDetail(c) {
  return c.minimum === null
    ? "Duración del traslado pendiente."
    : `Traslado de ${
      c.minimum === c.maximum ? c.minimum : c.minimum + "–" + c.maximum
    } min · ${estimateSources[c.source]}.`;
}
function connectionGap(c) {
  const b = trip.bookings.find((item) => item.id === c.departing);
  const until = b.bagDropCloses ? "el cierre de equipaje" : "la salida";
  return `<strong>${
    c.gross < 0
      ? "Faltan " + esc(spanText(-c.gross)) + " para llegar a " + until
      : esc(spanText(c.gross)) + " de margen hasta " + until
  }</strong><small>${esc(connectionDetail(c))}${c.margin ? " " + esc(c.margin) + "." : ""}</small>${
    me().role === "viewer" ? "" : button(
      "estimate",
      c.minimum === null ? "Estimar traslado" : "Editar estimación",
      "text-btn",
      b.id,
    )
  }`;
}
function connectionCards(day = "") {
  return trip.connections.filter((c) => !day || c.day === day).map((c) => {
    const a = trip.bookings.find((b) => b.id === c.arriving);
    const b = trip.bookings.find((b) => b.id === c.departing);
    const cutoff = b.bagDropCloses ? "Cierre de equipaje" : "Salida";
    const detail = connectionDetail(c);
    return `<section class="notice"><h3>Mi conexión · ${esc(b.from)}</h3>
      <p>Llegada a ${esc(a.to)} el ${esc(a.arriveDate || a.date)} a las ${
      esc(a.arrive)
    }.
      ${cutoff} el ${esc(c.day)} a las ${esc(b.bagDropCloses || b.depart)}.</p>
      <strong>${c.gross} min de margen bruto</strong><p>${esc(detail)}</p>
      ${c.margin ? "<p><strong>" + esc(c.margin) + "</strong></p>" : ""}
      ${
      me().role === "viewer" ? "" : button(
        "estimate",
        c.minimum === null ? "Estimar traslado" : "Editar estimación",
        "text-btn",
        b.id,
      )
    }
      </section>`;
  }).join("");
}
function estimateDialog(id) {
  const c = trip.connections.find((item) => item.departing === id);
  if (!c) throw new Error("La conexión ha cambiado. Vuelve a abrir el viaje.");
  const start = trip.places[c.arriving]?.to;
  const end = trip.places[c.departing]?.from;
  const routerControl = trip.routingAvailable
    ? (start?.lat != null && end?.lat != null
      ? button("driving-preview", "Calcular en coche con el motor de rutas") +
        '<div id="driving-result" role="status"></div>'
      : "<p>Ubica la llegada y la siguiente salida en el mapa para calcular el traslado en coche.</p>")
    : "";
  const limits = 'min="0" max="1440" step="1"';
  const options = Object.entries(estimateSources).map(([key, label]) =>
    `<option value="${key}" ${
      key === c.source ? "selected" : ""
    }>${label}</option>`
  ).join("");
  modal(
    "Estimar el traslado",
    `<p>Indica cuántos minutos necesitas desde la llegada hasta la siguiente salida o cierre de equipaje. Si tienes una sola cifra, repítela en ambos campos. La estimación se comparte con quienes hacen esta conexión.</p>${routerControl}` +
      form(
        "estimate",
        `<input type="hidden" name="arriving" value="${
          esc(c.arriving)
        }"><input type="hidden" name="departing" value="${
          esc(c.departing)
        }"><input type="hidden" name="version" value="${c.version}">` +
          control(
            "minimum",
            "Mínimo (min)",
            "number",
            c.minimum ?? "",
            true,
            limits,
          ) +
          control(
            "maximum",
            "Máximo (min)",
            "number",
            c.maximum ?? "",
            true,
            limits,
          ) +
          `<label><span id="estimate-source-label">Fuente de la estimación</span><select name="source" aria-labelledby="estimate-source-label" required><option value="">Selecciona la fuente</option>${options}</select></label>`,
        "Guardar estimación",
      ) +
      (c.minimum === null
        ? ""
        : button("clear-estimate", "Quitar estimación", "text-btn")),
  );
}
async function previewDriving() {
  const form = dialog.querySelector('form[data-form="estimate"]');
  const result = dialog.querySelector("#driving-result");
  result.textContent = "Calculando la ruta en coche…";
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
      `<p><strong>${estimate.minutes} min en coche · ${esc(km)} km</strong></p>
      <p>Datos del mapa · ${
        esc(estimate.dataset)
      }. Añade tiempo para salir del muelle o llegar al mostrador. El cálculo usa el mapa cargado, sin tráfico en directo.</p>` +
      (estimate.openStreetMap
        ? '<p><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a></p>'
        : "") +
      button(
        "use-driving",
        "Usar este tiempo",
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
        trip.connections.find((c) => c.departing === r.b.id && c.day === r.day);
      const gap = link
        ? `<div class="plan-gap"><span>Tu conexión en ${esc(r.b.from)}</span>${connectionGap(link)}</div>`
        : "";
      const change = waiting.get(r.b.id);
      const flag = change
        ? `<span class="pill amber">Cambio por revisar${
          change.patch.depart
            ? esc(": " + TripAtlas.timeLabels(r.b.kind).depart.toLowerCase() + " a las " + change.patch.depart)
            : ""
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
        button("detail", "Ver", "text-btn", r.b.id)
      }</div>`;
    }).join("")
  }</div>`;
}
function unresolved() {
  const onDay = (b) => !planDay || b.date === planDay || b.arriveDate === planDay;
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
      waiting.length === 1 ? "1 cambio por revisar" : waiting.length + " cambios por revisar"
    }</strong>${
      waiting.slice(0, 3).map(([c, b]) => `<span>${esc(titleOf(b))}: ${changeDiff(c, b)}</span>`).join("")
    }${button("tab", "Ver cambios por revisar", "text-btn", "Cambios")}</li>`);
  }
  for (const g of gaps) {
    const lodging = g.kind === "lodging";
    items.push(`<li><strong>${lodging ? "Revisar alojamiento" : "Revisar traslado"}</strong><span>${
      esc(
        lodging
          ? "Noches del " + shortDate(g.start) + " hasta la salida del " + shortDate(g.end)
          : g.from + " → " + g.to + " · " + shortDate(g.end),
      )
    }</span><small>${
      esc(g.travelers.filter((id) => !mine || id === trip.me).map(nameOf).join(", "))
    }</small>${
      me().role !== "viewer"
        ? button("fill-gap", lodging ? "Añadir estancia" : "Añadir traslado", "text-btn", String(trip.gaps.indexOf(g)))
        : ""
    }</li>`);
  }
  return items.length
    ? `<section class="panel"><h2>Por resolver</h2><ul class="todo">${items.join("")}</ul></section>`
    : "";
}
function plannedList() {
  const visibleIds = new Set(trip.planned.map(b => b.id));
  const items = trip.planned.filter(b => !planDay || b.date === planDay || b.arriveDate === planDay ||
    inProgress(b, planDay, visibleIds))
    .sort((a, b) => a.date.localeCompare(b.date) || hourOf(a).localeCompare(hourOf(b)));
  return items.map(b => `<article class="change"><small>${esc([types[b.kind], legLabel(b), longDate(b.date)].filter(Boolean).join(" · "))}</small>
    <h3>${esc(titleOf(b))}</h3><p>${esc([hourOf(b), b.flightNumber || b.trainNumber || b.ship, b.arrive && TripAtlas.timeLabels(b.kind).arrive + " " +
      [b.arriveDate, b.arrive].filter(Boolean).join(" "), b.checkOutDate && "Salida " + b.checkOutDate].filter(Boolean).join(" · "))}</p>
    <div class="actions">${me().role !== "viewer" ? button("confirm-planned", "Confirmar reserva", "", b.id) : ""}
    ${me().role === "reviewer" ? button("discard-planned", "Quitar del plan", "text-btn", b.id) : ""}</div></article>`).join("") ||
    '<p class="empty">No hay tramos previstos para este día.</p>';
}
function journey() {
  if (!trip.checklist && planMode === "checklist") planMode = "bookings";
  if (!trip.planned?.length && planMode === "planned") planMode = "bookings";
  const { bookings, ideas, days, intervalCalendar, preparations } = planFilter();
  const lists = planMode === "checklist";
  const proposed = planMode === "planned";
  const dateOptions = days.map((day) =>
    `<option value="${esc(day)}" ${day === planDay ? "selected" : ""}>${
      esc(longDate(day))
    }</option>`
  ).join("");
  return `<div class="layout"><section class="panel"><div class="section-head"><h2>${
    proposed ? "Itinerario por confirmar" : lists ? "Preparativos del viaje" : planMode === "ideas" ? "Ideas del viaje" : "Agenda de reservas"
  }</h2><div class="toggle" ${proposed ? "hidden" : ""}>${
    button("filter", "Para mí", mine ? "active" : "", "mine")
  }${
    button("filter", "Todo el grupo", mine ? "" : "active", "all")
  }</div></div><div class="planner-controls"><div class="toggle">${
    button(
      "plan-mode",
      "Confirmado",
      planMode === "bookings" ? "active" : "",
      "bookings",
    )
  }${
    button("plan-mode", "Ideas", planMode === "ideas" ? "active" : "", "ideas")
  }${
    trip.planned?.length ? button("plan-mode", "Por confirmar (" + trip.planned.length + ")", proposed ? "active" : "", "planned") : ""
  }${
    trip.checklist ? button("plan-mode", "Preparativos", lists ? "active" : "", "checklist") : ""
  }</div><label>Día del viaje${
    intervalCalendar ? `<input id="plan-day" type="date" min="${esc(days[0])}" max="${esc(days.at(-1))}" value="${esc(planDay)}">` :
      `<select id="plan-day"><option value="">Todos los días</option>${dateOptions}</select>`
  }</label>${intervalCalendar && planDay ? button("all-days", "Todos los días", "text-btn") : ""}${
    planMode === "bookings" ? button("directory", "Reservas y billetes") : ""
  }${
    narrowMap.matches && !lists && !proposed
      ? button("toggle-map", mapOpen ? "Ocultar mapa" : "Mostrar mapa")
      : ""
  }</div>${
    proposed ? plannedList() : lists ? checklistPanel(preparations) : planMode === "ideas" ? ideaList(ideas) : agenda(bookings, planDay, planRows)
  }</section><aside class="stack">${
    planMode === "bookings" ? unresolved() : ""
  }${lists || proposed ? "" : mapPanel()}${peopleCard()}<section class="panel"><h2>Herramientas del viaje</h2><div class="tools-list">${
    button("day-route", "Ordenar paradas") + button("duplicate-trip", "Duplicar viaje")
  }${
    button("notes-page", "Notas del viaje") + button("flight-history", "Mis vuelos")
  }${
    trip.costs ? button("costs", "Costes del viaje", "", me().role === "viewer" ? "shared" : "personal") : ""
  }${
    button("offline", "Guardar para consultar offline")
  }${
    button("emails", "Mis avisos por correo") + button("device-push", "Avisos en este dispositivo") +
    button("assistant", "Conectar un asistente")
  }${
    trip.owner ? button("share", "Gestionar enlace de lectura") : ""
  }</div></section></aside></div>`;
}
narrowMap.addEventListener("change", () => {
  if (trip && tab === "Viaje") render();
});
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(drawMap, 100);
});
