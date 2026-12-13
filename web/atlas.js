"use strict";

// Coordinates belong to a specific end of a booking, even when two places have the same name.
const TripAtlas = (() => {
  // La copia sin conexión carga este archivo sin i18n.js: allí los textos quedan en español.
  const tr = typeof TripI18n === "object" ? TripI18n.tr : (text) => text;
  const visits = { restaurant: tr("Restaurante"), activity: tr("Actividad") };
  function timeLabels(kind) {
    if (kind === "car") return { date: tr("Fecha de recogida"), depart: tr("Recogida"), arrive: tr("Devolución"), arriveDate: tr("Fecha de devolución") };
    if (visits[kind]) return { depart: tr("Inicio"), arrive: tr("Fin"), arriveDate: tr("Fecha de fin") };
    return { depart: tr("Salida"), arrive: tr("Llegada"), arriveDate: tr("Fecha de llegada") };
  }
  function bookingStops(bookings, places) {
    const stops = [];
    const visible = new Set(bookings.map(b => b.id));
    for (const b of bookings) {
      const slots = b.location ? ["location"] : ["from", "to"];
      for (const slot of slots) {
        const isEnd = slot === "to";
        const point = places[b.id]?.[slot];
        stops.push({
          key: b.id + "/" + slot,
          booking: b.id,
          slot,
          name: b[slot],
          address: slot === "location" ? b.private?.address : "",
          day: isEnd ? b.arriveDate || b.date : b.date,
          hour: isEnd ? b.arrive || "" : b.depart || b.checkIn || "",
          type: b.kind === "car" ? (isEnd ? tr("Devolución") : tr("Recogida"))
            : b.kind === "cruise" ? (isEnd ? tr("Llegada a puerto") : tr("Salida de puerto"))
            : slot === "from" ? tr("Salida") : isEnd ? tr("Destino") : visits[b.kind] || tr("Estancia"),
          lat: point?.lat ?? null,
          lon: point?.lon ?? null,
          version: point?.version ?? 0,
          editable: Object.hasOwn(places, b.id),
          ...(isEnd && b.portCall && !b.portCall.overlap && visible.has(b.portCall.next) ? { inPortUntil: b.portCall.date } : {}),
        });
        if (slot === "from" && b.bagDropDate && b.bagDropCloses) {
          stops.push({ ...stops.at(-1), key: b.id + "/bagDrop", day: b.bagDropDate, hour: b.bagDropCloses,
            type: tr("Cierre de equipaje"), editKey: b.id + "/from" });
        } else if (visits[b.kind] && b.arriveDate && b.arriveDate !== b.date) {
          stops.push({ ...stops.at(-1), key: b.id + "/end", day: b.arriveDate,
            hour: b.arrive, type: tr("Fin"), editable: false });
        } else if (slot === "location" && b.checkOutDate) {
          stops.push({
            ...stops.at(-1),
            key: b.id + "/checkout",
            day: b.checkOutDate,
            hour: "",
            type: tr("Salida del alojamiento"),
            editable: false,
          });
        }
      }
    }
    return stops.sort((a, b) =>
      a.day.localeCompare(b.day) ||
      (a.hour || "99").localeCompare(b.hour || "99")
    );
  }

  function stopsOnDay(stops, day) {
    if (!day) return stops;
    const visible = stops.filter(p => p.day === day);
    for (const stop of stops) {
      if (stop.day < day && day < stop.inPortUntil) {
        visible.push({ ...stop, day, hour: "", type: tr("Escala"), editable: false });

      }
    }
    return visible;
  }

  function markers(stops) {
    const seen = new Map();
    return stops.map((s) => {
      if (s.lat === null || s.lon === null) return { ...s, number: null };
      const key = s.lat + "," + s.lon;
      if (!seen.has(key)) seen.set(key, seen.size + 1);
      return { ...s, number: seen.get(key) };
    });
  }

  function longitudeSpan(points) {
    // Fit the shortest longitude interval, including trips across the date line.
    const xs = points.map((p) => (p.lon + 360) % 360).sort((a, b) => a - b);
    let gap = -1, start = xs[0];
    for (let i = 0; i < xs.length; i++) {
      const next = xs[(i + 1) % xs.length] + (i === xs.length - 1 ? 360 : 0);
      if (next - xs[i] > gap) {
        gap = next - xs[i];
        start = next % 360;
      }
    }
    return { west: start > 180 ? start - 360 : start, width: 360 - gap };
  }
  function viewport(points, width, height, focus, zoom) {
    const span = longitudeSpan(points);
    const ys = points.map((p) => p.lat);
    const bottom = Math.min(...ys), top = Math.max(...ys);
    const lat = focus?.lat ?? (bottom + top) / 2,
      lon = focus?.lon ?? span.west + span.width / 2;
    const aspect = Math.max(.08, Math.cos(lat * Math.PI / 180));
    const scale = Math.min(
      (width - 48) / Math.max(.15, span.width * aspect),
      (height - 48) / Math.max(.15, top - bottom),
    ) * zoom;
    return { lat, lon, scale, aspect };
  }

  function draw(canvas, stops, land, { focus = null, zoom = 1 } = {}) {
    const points = stops.filter((s) => s.number !== null);
    if (!points.length) return;
    const w = Math.max(
        180,
        Math.round(canvas.getBoundingClientRect().width || 400),
      ),
      h = 240;
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    const ctx = canvas.getContext("2d");
    ctx.scale(ratio, ratio);
    ctx.fillStyle = "#dce5ee";
    ctx.fillRect(0, 0, w, h);
    const { lat, lon, scale, aspect } = viewport(points, w, h, focus, zoom);
    const x = (v) => w / 2 + (v - lon) * scale * aspect;
    const y = (v) => h / 2 - (v - lat) * scale;
    const north = lat + h / (2 * scale), south = lat - h / (2 * scale);
    const west = lon - w / (2 * scale * aspect),
      east = lon + w / (2 * scale * aspect);
    ctx.fillStyle = "#ffffff";
    ctx.strokeStyle = "#9fb0c2";
    ctx.lineWidth = .65;
    for (
      let copy = Math.floor((west + 180) / 360);
      copy <= Math.floor((east + 180) / 360);
      copy++
    ) {
      const offset = copy * 360;
      for (const polygon of land) {
        if (
          polygon.north < south || polygon.south > north ||
          polygon.east + offset < west || polygon.west + offset > east
        ) continue;
        ctx.beginPath();
        for (const ring of polygon.rings) {
          for (let i = 0; i < ring.length; i += 2) {
            const px = x(ring[i] / 1000 + offset), py = y(ring[i + 1] / 1000);
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.closePath();
        }
        ctx.fill("evenodd");
        ctx.stroke();
      }
    }
    const px = (point) =>
      x(point.lon + 360 * Math.round((lon - point.lon) / 360));
    const origins = new Map(
      points.filter((s) => s.slot === "from").map((s) => [s.booking, s]),
    );
    ctx.strokeStyle = "#12233f";
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 4]);
    for (const stop of points) {
      const origin = origins.get(stop.booking);
      if (stop.slot !== "to" || !origin) continue;
      const start = px(origin),
        delta = ((stop.lon - origin.lon + 540) % 360 - 180) * scale * aspect;
      for (const offset of [-360, 0, 360]) {
        const shift = offset * scale * aspect;
        ctx.beginPath();
        ctx.moveTo(start + shift, y(origin.lat));
        ctx.lineTo(start + shift + delta, y(stop.lat));
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    const drawn = new Set(), labels = [];
    for (const point of points) {
      if (drawn.has(point.number)) continue;
      drawn.add(point.number);
      const x = px(point), anchorY = y(point.lat);
      if (x < 0 || x > w || anchorY < 0 || anchorY > h) continue;
      const positions = [[x, anchorY]];
      for (const radius of [25, 50, 75]) {
        for (let i = 0; i < 8; i++) {
          const angle = i * Math.PI / 4;
          positions.push([
            x + radius * Math.cos(angle),
            anchorY + radius * Math.sin(angle),
          ]);
        }
      }
      const [cx, cy] = positions.find(([a, b]) =>
        a >= 12 && a <= w - 12 && b >= 12 && b <= h - 12 &&
        labels.every((other) =>
          Math.hypot(a - other.cx, b - other.cy) >= 24
        )
      ) || positions[0];
      labels.push({ cx, cy, number: point.number });
      if (cx !== x || cy !== anchorY) {
        ctx.strokeStyle = "#12233f";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, anchorY);
        ctx.lineTo(cx, cy);
        ctx.stroke();
        ctx.fillStyle = "#12233f";
        ctx.fillRect(x - 1.5, anchorY - 1.5, 3, 3);
      }
    }
    for (const { cx, cy, number } of labels) {
      ctx.fillStyle = "#ffcc00";
      ctx.strokeStyle = "#12233f";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 11, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#12233f";
      ctx.font = "bold 11px system-ui";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(number), cx, cy);
    }
    canvas.dataset.status = "ready";
  }
  function prepare(raw) {
    return raw.map((rings) => {
      let west = 180, east = -180, north = -90, south = 90;
      for (const ring of rings) {
        for (let i = 0; i < ring.length; i += 2) {
          const x = ring[i] / 1000, y = ring[i + 1] / 1000;
          west = Math.min(west, x);
          east = Math.max(east, x);
          north = Math.max(north, y);
          south = Math.min(south, y);
        }
      }
      return { rings, west, east, north, south };
    });
  }
  return { visits, timeLabels, bookingStops, stopsOnDay, markers, longitudeSpan, draw, prepare };
})();
