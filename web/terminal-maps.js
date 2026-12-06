const TripTerminalMaps = (() => {
  // El itinerario autónomo incluye este archivo sin i18n.js: allí los textos quedan en español.
  const tr = typeof TripI18n === "object" ? TripI18n.tr : (text, values) => values
    ? text.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m)) : text;
  const airports = {
    CEB: {
      name: tr("Mactán-Cebú"), center: [10.3145, 123.9780], radiusKm: 1.2,
      aliases: ["mactan cebu", "mactan cebu international airport", "aeropuerto internacional de mactan cebu"],
      guide: [tr("Plano por plantas de Cebú · Living Map"), "https://protocxmactancebuairport.lmp.prod.livingmap.com/?floor=0&lang=en-GB#16/10.3151/123.9778/135"],
    },
    USU: {
      name: tr("Busuanga · Corón"), center: [12.1199, 120.0987], radiusKm: 0.7,
      aliases: ["busuanga airport", "francisco b reyes airport", "aeropuerto francisco b reyes"],
    },
    MNL: {
      name: tr("Manila · Ninoy Aquino"), center: [14.5120, 121.0110], radiusKm: 1.8,
      aliases: ["ninoy aquino", "ninoy aquino international airport", "aeropuerto internacional ninoy aquino"],
      guide: [tr("Llegadas y salidas de la T3 · ANA"), "https://www.ana.co.jp/es/mx/travel-information/airport-and-city-info/manila/"],
    },
  };
  const escape = value => String(value).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  let loading;
  function loadGeometry() {
    if (typeof TerminalGeometry !== "undefined") return Promise.resolve();
    if (!loading) {
      loading = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "/terminal-geometry.js";
        script.onload = resolve;
        script.onerror = () => { loading = null; script.remove(); reject(); };
        document.head.append(script);
      });
    }
    return loading;
  }

  function airportFor(place, point) {
    const text = (place || "").trim();
    const explicit = text.match(/^([a-z]{3})$/i) || text.match(/\(([a-z]{3})\)$/i) || text.match(/\[([a-z]{3})\]$/i) ||
      text.match(/^([A-Z]{3})\s+[-–—]\s+/) || text.match(/\s+[-–—]\s+([A-Z]{3})$/);
    if (explicit) {
      const code = explicit[1].toUpperCase();
      return Object.hasOwn(airports, code) ? code : null;
    }
    const name = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9]+/g, " ").trim();
    const named = Object.keys(airports).find(code => airports[code].aliases.includes(name));
    if (named) return named;
    if (!Number.isFinite(point?.lat) || !Number.isFinite(point.lon)) return null;
    return Object.keys(airports).find(code => {
      const { center: [lat, lon], radiusKm } = airports[code];
      return 111.2 * Math.hypot(point.lat - lat, (point.lon - lon) * Math.cos(lat * Math.PI / 180)) <= radiusKm;
    });
  }

  const services = { A: tr("Aseo accesible en silla de ruedas"), WC: tr("Aseo"), i: tr("Información") };

  function diagram(code, ticketTerminal, floor) {
    const airport = TerminalGeometry.airports[code];
    const [building, level] = (floor || "").split(":");
    const { terminals, metres, bar, levels } = building ? airport.floors[building] : airport;
    const match = /^(?:terminal\s*|t\s*)?(\d+)$/i.exec((ticketTerminal || "").trim());
    const selected = match ? "T" + match[1] : "";
    const shapes = [], labels = [];
    for (const [label, { polygons, anchor: [x, y] }] of Object.entries(terminals)) {
      const fill = label === selected ? "#a9d5b1" : "#d5ddd4";
      for (const points of polygons) shapes.push('<polygon fill="' + fill + '" stroke="#426358" points="' + points + '"/>');
      if (!building) labels.push('<g transform="translate(' + x + ' ' + y + ')"><rect x="-13" y="-9" width="26" height="18" rx="4" fill="#234c40"/>' +
        '<text y="4" text-anchor="middle" fill="white" font-size="12">' + label + '</text></g>');
    }
    const points = levels?.[level] || [];
    for (const [x, y, symbol] of points) {
      labels.push('<g transform="translate(' + x + ' ' + y + ')"><circle r="8" fill="#234c40" stroke="white"/>' +
        '<text y="3" text-anchor="middle" fill="white" font-size="9" font-weight="bold">' + symbol + '</text></g>');
    }
    const coverage = Object.keys(terminals).map(key => key === "T" ? tr("Terminal de pasajeros") : key).join(", ");
    const heading = building ? tr("{building} · planta {level}", { building, level }) : coverage;
    const key = [...new Set(points.map(p => p[2]))].map(s => s + ' = ' + services[s]).join(' · ');
    const legend = building ? heading + '. ' + key : tr("En el plano: {terminals}.", { terminals: coverage });
    return '<svg viewBox="0 0 360 216" role="img" aria-label="' + escape(airports[code].name + ' · ' + heading) +
      '" style="display:block;width:100%;max-width:32rem;height:auto;background:#f1f4ee;border-radius:.5rem" font-family="system-ui,sans-serif">' +
      shapes.join("") + labels.join("") + '<g fill="#234c40" font-size="12"><text x="337" y="19">N</text>' +
      '<path d="M341 25l-4 9 4-2 4 2z"/><path d="M14 199v4h' + bar + 'v-4" fill="none" stroke="#234c40"/>' +
      '<text x="14" y="195">' + metres + ' m</text></g></svg><p>' + legend + '</p>';
  }

  function floorSelector(code) {
    const { floors } = TerminalGeometry.airports[code];
    if (!floors) return "";
    let options = '<option value="">' + tr("Edificios de pasajeros") + '</option>';
    for (const [label, { levels }] of Object.entries(floors)) {
      for (const level of Object.keys(levels).sort((a, b) => Number(a) - Number(b))) {
        options += '<option value="' + label + ':' + level + '">' + tr("{building} · planta {level}", { building: label, level }) + '</option>';
      }
    }
    return '<label>' + tr("Vista del plano") + ' <select data-terminal-floor>' + options + '</select></label>';
  }

  function redraw(plan) {
    plan.querySelector("[data-diagram]").innerHTML = diagram(plan.dataset.airport, plan.dataset.ticket,
      plan.querySelector("[data-terminal-floor]")?.value);
  }
  document.addEventListener("toggle", async e => {
    const plan = e.target;
    if (!plan.matches?.(".terminal-plan[open]") || plan.dataset.ready) return;
    try {
      await loadGeometry();
      plan.querySelector("[data-floor-selector]").innerHTML = floorSelector(plan.dataset.airport);
      redraw(plan);
      plan.querySelector("[data-map-edition]").textContent = TerminalGeometry.edition;
      plan.dataset.ready = "1";
    } catch {
      plan.querySelector("[data-diagram]").textContent = tr("No se ha podido cargar el plano. Vuelve a abrirlo para reintentar.");
    }
  }, true);
  document.addEventListener("change", e => {
    if (e.target.matches("[data-terminal-floor]")) redraw(e.target.closest(".terminal-plan"));
  });

  function render(booking, places) {
    if (booking.kind !== "flight") return "";
    const plans = [];
    for (const [slot, field] of [["from", "departureTerminal"], ["to", "arrivalTerminal"]]) {
      const code = airportFor(booking[slot], places?.[slot]);
      if (!code) continue;
      const { name, guide } = airports[code];
      const ticket = booking[field];
      const interior = guide ? '<p><a href="' + escape(guide[1]) + '" target="_blank" rel="noopener noreferrer">' +
        tr("{guide} (en línea)", { guide: escape(guide[0]) }) + '</a></p>' : "";
      const summary = slot === "from" ? tr("Plano de salida · {airport} ({code})", { airport: name, code })
        : tr("Plano de llegada · {airport} ({code})", { airport: name, code });
      plans.push('<details class="terminal-plan" data-airport="' + code + '" data-ticket="' + escape(ticket || "") +
        '"><summary>' + summary + '</summary>' +
        (ticket ? '<p>' + tr("Terminal indicada en la reserva: {terminal}", { terminal: '<strong>' + escape(ticket) + '</strong>' }) + '</p>' : '') +
        '<div data-floor-selector></div><div data-diagram>' + tr("Cargando plano…") + '</div>' +
        '<small>' + tr("Cartografía {edition}", { edition: '<span data-map-edition></span>' }) +
        ' · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a></small>' +
        interior + '</details>');
    }
    return plans.join("");
  }
  return { render };
})();

for (const element of document.querySelectorAll("[data-flight-plans]")) {
  const { booking, places } = JSON.parse(element.dataset.flightPlans);
  element.innerHTML = TripTerminalMaps.render(booking, places);
}
