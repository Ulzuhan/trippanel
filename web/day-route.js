"use strict";

// A day route fixes its endpoints. Only the selected ideas between them may move.
const TripDayRoute = (() => {
  // La página autónoma incluye este archivo sin i18n.js: allí los textos quedan en español.
  const tr = typeof TripI18n === "object" ? TripI18n.tr : (text, values) => values
    ? text.replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m)) : text;
  const locale = typeof TripI18n === "object" ? TripI18n.locale : (spanish = "es") => spanish;
  function directMetres(a, b) {
    const rad = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
      Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2;
    return 12742000 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
  }

  function shortest(matrix) {
    const end = matrix.length - 1, visits = end - 1;
    if (visits < 0 || visits > 8) throw new Error(tr("Elige hasta ocho visitas intermedias."));
    const states = 1 << visits;
    const cost = new Float64Array(states * end);
    const next = new Int8Array(cost.length);
    next.fill(-1);
    // cost[remaining, here] is the minimum cost from here through remaining to the destination.
    for (let here = 0; here < end; here++) cost[here] = matrix[here][end] ?? Infinity;
    for (let remaining = 1; remaining < states; remaining++) {
      for (let here = 0; here < end; here++) {
        const at = remaining * end + here;
        cost[at] = Infinity;
        for (let i = 0; i < visits; i++) {
          const bit = 1 << i;
          if (!(remaining & bit) || matrix[here][i + 1] == null) continue;
          const total = matrix[here][i + 1] + cost[(remaining ^ bit) * end + i + 1];
          if (total < cost[at]) {
            cost[at] = total;
            next[at] = i;
          }
        }
      }
    }
    let remaining = states - 1, here = 0;
    const total = cost[remaining * end];
    if (!Number.isFinite(total)) return null;
    const order = [here];
    while (remaining) {
      const i = next[remaining * end + here];
      here = i + 1;
      order.push(here);
      remaining ^= 1 << i;
    }
    return { order: [...order, end], total };
  }

  function element(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }
  function selectField(parent, label) {
    const wrapper = element("label", label);
    const select = element("select");
    select.setAttribute("aria-label", label);
    wrapper.append(select);
    parent.append(wrapper);
    return select;
  }
  function pointLabel(p) {
    return [p.name, p.type === "Idea" ? tr("Idea") : p.type, p.hour].filter(Boolean).join(" · ");
  }
  function mount(container, all, initialDay, driving, connections = []) {
    const points = all.filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon));
    const byDay = new Map();
    for (const p of points) {
      if (!byDay.has(p.day)) byDay.set(p.day, []);
      byDay.get(p.day).push(p);
    }
    const days = [...byDay.keys()].filter(d => byDay.get(d).length >= 2).sort();
    if (!days.length) {
      container.append(element("p", tr("Añade coordenadas a dos o más paradas del mismo día para calcular un recorrido.")));
      return;
    }
    const form = element("form");
    form.className = "day-route";
    const day = selectField(form, tr("Día del recorrido"));
    for (const d of days) day.add(new Option(d, d));
    day.value = days.includes(initialDay) ? initialDay : days[0];
    const start = selectField(form, tr("Punto de partida"));
    const end = selectField(form, tr("Destino del recorrido"));
    const stops = element("fieldset");
    form.append(stops);
    const mode = selectField(form, tr("Ordenar por"));
    mode.add(new Option(tr("Distancia en línea recta"), "direct"));
    if (driving) mode.add(new Option(tr("Tiempo de conducción"), "driving"));
    const submit = element("button", tr("Calcular recorrido"));
    submit.type = "submit";
    const output = element("div");
    output.setAttribute("aria-live", "polite");
    form.append(submit);
    container.append(form, output);
    let generation = 0;
    function reset() {
      generation++;
      submit.disabled = false;
      output.replaceChildren();
    }
    function choices() {
      for (const box of stops.querySelectorAll("input")) {
        const anchor = box.value === start.value || box.value === end.value;
        box.disabled = anchor;
        box.closest("label").hidden = anchor;
      }
      const none = !stops.querySelector("input:enabled");
      stops.hidden = none;
    }
    function fill() {
      const items = byDay.get(day.value);
      start.replaceChildren();
      end.replaceChildren();
      stops.replaceChildren(element("legend", tr("Visitas intermedias (hasta ocho)")));
      const ideas = items.filter(p => p.type === "Idea");
      for (const p of items) {
        for (const select of [start, end]) select.add(new Option(pointLabel(p), p.key));
      }
      start.value = items[0].key;
      end.value = (items.filter(p => p.type !== "Idea" && p.key !== start.value).at(-1) || items.at(-1)).key;
      for (const p of ideas) {
        const label = element("label");
        const box = element("input");
        box.type = "checkbox";
        box.value = p.key;
        box.checked = ideas.length <= 8;
        label.className = "check";
        label.append(box, document.createTextNode(p.name));
        stops.append(label);
      }
      choices();
    }
    fill();
    form.addEventListener("change", event => {
      reset();
      if (event.target === day) fill();
      if (event.target === start || event.target === end) choices();
    });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      event.stopPropagation();
      reset();
      const token = generation;
      try {
        const items = byDay.get(day.value);
        const selected = [...stops.querySelectorAll("input:checked:enabled")].map(box => box.value);
        if (selected.length > 8) throw new Error(tr("Selecciona como máximo ocho visitas intermedias."));
        if (start.value === end.value && !selected.length) throw new Error(tr("Añade una visita para volver al punto de partida."));
        const keys = [start.value, ...selected, end.value];
        const ordered = keys.map(k => items.find(p => p.key === k));
        if (ordered[0].hour && ordered.at(-1).hour && ordered[0].hour > ordered.at(-1).hour) {
          throw new Error(tr("La reserva de destino tiene una hora anterior a la de partida."));
        }
        const road = mode.value === "driving";
        submit.disabled = true;
        output.textContent = tr("Calculando el recorrido…");
        const response = road ? await driving(day.value, ordered) : null;
        if (generation !== token || !container.isConnected) return;
        const matrix = road ? response.seconds : ordered.map(a => ordered.map(b => directMetres(a, b)));
        const best = shortest(matrix);
        if (!best) throw new Error(tr("Ningún recorrido en coche conecta todas las visitas con estos extremos."));
        const unit = n => road ? Math.ceil(n / 60) + " min" :
          (n / 1000).toLocaleString(locale(), { maximumFractionDigits: 2 }) + " km";
        const caption = road ? tr("Conducción estimada · {time}", { time: unit(best.total) })
          : tr("Distancia en línea recta · {distance}", { distance: unit(best.total) });
        output.replaceChildren(element("h3", tr("Recorrido propuesto")), element("p", caption));
        const note = road ? tr("Mapa · {dataset}. Añade tiempo para las visitas y las esperas.", { dataset: response.dataset })
          : tr("Distancia geográfica entre puntos. Comprueba carreteras y ferries antes de salir.");
        output.append(element("p", note));
        const list = element("ol"), lines = [day.value, caption, note];
        const link = connections.find(c => c.arriving + "/to" === keys[0] && (!c.day || c.day === day.value) &&
          [c.departing + "/from", c.departing + "/bagDrop"].includes(keys.at(-1)));
        if (link) {
          let timing = tr("Margen entre la llegada y la hora límite de la conexión · {minutes} min.", { minutes: link.gross });
          if (road) {
            const left = link.gross - Math.ceil(best.total / 60);
            timing += " " + (left >= 0 ? tr("Quedan {minutes} min para visitas y esperas.", { minutes: left }) :
              tr("El recorrido supera el margen en {minutes} min.", { minutes: Math.abs(left) }));
          }
          lines.push(timing);
          output.append(element("p", timing));
        }
        for (const [step, index] of best.order.entries()) {
          const leg = step ? " · " + tr("{amount} desde la anterior", { amount: unit(matrix[best.order[step - 1]][index]) }) : "";
          const label = pointLabel(ordered[index]) + leg;
          list.append(element("li", label));
          lines.push((step + 1) + ". " + label);
        }
        output.append(list);
        if (road && response.openStreetMap) {
          const credit = element("a", "© OpenStreetMap contributors");
          credit.href = "https://www.openstreetmap.org/copyright";
          credit.target = "_blank";
          credit.rel = "noopener noreferrer";
          output.append(credit);
          lines.push("© OpenStreetMap contributors · " + credit.href);
        }
        const save = element("button", tr("Guardar recorrido en texto"));
        save.type = "button";
        save.addEventListener("click", () => {
          const link = element("a");
          link.href = URL.createObjectURL(new Blob([lines.join("\n") + "\n"], { type: "text/plain;charset=utf-8" }));
          link.download = "recorrido-" + day.value + ".txt";
          document.body.append(link);
          link.click();
          link.remove();
          setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        });
        output.append(save);
      } catch (error) {
        if (generation !== token || !container.isConnected) return;
        output.textContent = error.message;
        if (mode.value === "driving" && (error.status === 503 || error instanceof TypeError)) {
          output.replaceChildren(element("p", tr("No se ha podido consultar el tiempo de conducción.")));
          const direct = element("button", tr("Calcular por distancia en línea recta"));
          direct.type = "button";
          direct.addEventListener("click", () => {
            mode.value = "direct";
            form.requestSubmit();
          });
          output.append(direct);
        }
      } finally {
        if (generation === token) submit.disabled = false;
      }
    });
  }
  return { directMetres, shortest, mount };
})();
if (typeof module !== "undefined") module.exports = TripDayRoute;

if (typeof document !== "undefined") {
  const offline = document.querySelector("#offline-route");
  offline?.addEventListener("toggle", () => {
    const data = document.querySelector("#map-data");
    const map = data ? JSON.parse(data.textContent) : { bookings: [], places: {} };
    const stops = data ? TripAtlas.bookingStops(map.bookings, map.places) : [];
    for (const point of document.querySelectorAll("#trip-ideas article [data-lat]")) {
      const idea = point.closest("article");
      stops.push({ key: "idea/" + stops.length, type: "Idea", name: idea.querySelector("h3").textContent,
        day: idea.querySelector("time").textContent, lat: Number(point.dataset.lat), lon: Number(point.dataset.lon) });
    }
    TripDayRoute.mount(offline.querySelector("div"), stops, document.querySelector("#offline-day")?.value, null, map.connections);
  }, { once: true });
}
