import type { Booking, Places, Stop, Marker, Position, Pin, Located, Fields } from "./model";
import { tr } from "./i18n";
export type Land = ReturnType<typeof prepare>;
export const visits: Fields = { restaurant: tr("Restaurante"), activity: tr("Actividad") };
export function timeLabels(kind?: string) {
  if (kind === "car")
    return {
      date: tr("Fecha de recogida"),
      depart: tr("Recogida"),
      arrive: tr("Devolución"),
      arriveDate: tr("Fecha de devolución"),
    };
  if (kind && visits[kind]) return { depart: tr("Inicio"), arrive: tr("Fin"), arriveDate: tr("Fecha de fin") };
  return { depart: tr("Salida"), arrive: tr("Llegada"), arriveDate: tr("Fecha de llegada") };
}
export function bookingStops(bookings: Booking[], places: Places) {
  const stops: Stop[] = [];
  const visible = new Set(bookings.map((b) => b.id));
  for (const b of bookings) {
    const slots = b.location ? ["location"] : ["from", "to"];
    for (const slot of slots as ("from" | "to" | "location")[]) {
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
        type:
          b.kind === "car"
            ? isEnd
              ? tr("Devolución")
              : tr("Recogida")
            : b.kind === "cruise"
              ? isEnd
                ? tr("Llegada a puerto")
                : tr("Salida de puerto")
              : slot === "from"
                ? tr("Salida")
                : isEnd
                  ? tr("Destino")
                  : visits[b.kind] || tr("Estancia"),
        lat: point?.lat ?? null,
        lon: point?.lon ?? null,
        version: point?.version ?? 0,
        suggested: point?.suggested,
        editable: Object.hasOwn(places, b.id),
        ...(slot === "location" && b.checkOutDate ? { stayUntil: b.checkOutDate } : {}),
        ...(isEnd && b.portCall && !b.portCall.overlap && visible.has(b.portCall.next)
          ? { inPortUntil: b.portCall.date }
          : {}),
      });
      if (slot === "from" && b.bagDropDate && b.bagDropCloses) {
        stops.push({
          ...stops.at(-1)!,
          key: b.id + "/bagDrop",
          day: b.bagDropDate,
          hour: b.bagDropCloses,
          type: tr("Cierre de equipaje"),
          editKey: b.id + "/from",
        });
      } else if (visits[b.kind] && b.arriveDate && b.arriveDate !== b.date) {
        stops.push({
          ...stops.at(-1)!,
          key: b.id + "/end",
          day: b.arriveDate,
          hour: b.arrive,
          type: tr("Fin"),
          editable: false,
        });
      } else if (slot === "location" && b.checkOutDate) {
        stops.push({
          ...stops.at(-1)!,
          key: b.id + "/checkout",
          day: b.checkOutDate,
          hour: "",
          type: tr("Salida del alojamiento"),
          editable: false,
        });
      }
    }
  }
  return stops.sort((a, b) => a.day.localeCompare(b.day) || (a.hour || "99").localeCompare(b.hour || "99"));
}

export function stopsOnDay(stops: Stop[], day: string) {
  if (!day) return stops;
  const visible = stops.filter((p) => p.day === day);
  for (const stop of stops) {
    if (stop.day < day && stop.inPortUntil && day < stop.inPortUntil) {
      visible.push({ ...stop, day, hour: "", type: tr("Escala"), editable: false });
    } else if (stop.day < day && stop.stayUntil && day < stop.stayUntil) {
      visible.push({ ...stop, day, hour: "", editable: false });
    }
  }
  return visible;
}

export function markers(stops: Stop[]): Marker[] {
  const seen = new Map<string, number>();
  return stops.map((s) => {
    if (
      s.lat === null ||
      s.lon === null ||
      !Number.isFinite(s.lat) ||
      !Number.isFinite(s.lon) ||
      Math.abs(s.lat) > 90 ||
      Math.abs(s.lon) > 180
    )
      return { ...s, number: null };
    // ±180° son el mismo meridiano; en un polo todas las longitudes coinciden.
    const key = s.lat + "," + (Math.abs(s.lat) === 90 ? 0 : s.lon === 180 ? -180 : s.lon);
    if (!seen.has(key)) seen.set(key, seen.size + 1);
    return { ...s, lat: s.lat, lon: s.lon, number: seen.get(key)! };
  });
}

export function longitudeSpan(points: Position[]) {
  // Fit the shortest longitude interval, including trips across the date line.
  const xs = points.map((p) => (p.lon + 360) % 360).sort((a, b) => a - b);
  let gap = -1,
    start = xs[0];
  for (let i = 0; i < xs.length; i++) {
    const next = xs[(i + 1) % xs.length] + (i === xs.length - 1 ? 360 : 0);
    if (next - xs[i] > gap) {
      gap = next - xs[i];
      start = next % 360;
    }
  }
  return { west: start > 180 ? start - 360 : start, width: 360 - gap };
}
function viewport(points: Position[], width: number, height: number, focus: Position | null, zoom: number) {
  const span = longitudeSpan(points);
  const ys = points.map((p) => p.lat);
  const bottom = Math.min(...ys),
    top = Math.max(...ys);
  const lat = focus?.lat ?? (bottom + top) / 2,
    lon = focus?.lon ?? span.west + span.width / 2;
  const aspect = Math.max(0.08, Math.cos((lat * Math.PI) / 180));
  const scale =
    Math.min(
      Math.max(width - 48, width / 2) / Math.max(0.15, span.width * aspect),
      Math.max(height - 48, height / 2) / Math.max(0.15, top - bottom)
    ) * zoom;
  return { lat, lon, scale, aspect };
}

type Projection = Position & { scale: number; aspect: number };
const mapViews = new WeakMap<HTMLCanvasElement, Projection>();

export function pointAt(canvas: HTMLCanvasElement, x: number, y: number): Position | null {
  const view = mapViews.get(canvas);
  if (!view) return null;
  const bounds = canvas.getBoundingClientRect();
  const lat = view.lat - (y - bounds.top - bounds.height / 2) / view.scale;
  const lon = view.lon + (x - bounds.left - bounds.width / 2) / (view.scale * view.aspect);
  return Math.abs(lat) > 90 ? null : { lat, lon: ((((lon + 180) % 360) + 360) % 360) - 180 };
}

// El lienzo de la copia HTML pinta sus propios números. En la web, las
// mismas posiciones se ocupan con botones nativos, incluidos los de teclado.
export function draw(
  canvas: HTMLCanvasElement,
  stops: Marker[],
  land: Land,
  {
    focus = null,
    zoom = 1,
    interactive = false,
    selected = null,
    dark = false,
  }: {
    focus?: Position | null;
    zoom?: number;
    interactive?: boolean;
    selected?: Located | null;
    dark?: boolean;
  } = {}
) {
  const points = stops.filter((s) => s.number !== null);
  if (!points.length) return [];
  const bounds = canvas.getBoundingClientRect();
  const w = Math.round(bounds.width || 400),
    h = Math.round(bounds.height || 240);
  const view = viewport(points, w, h, focus, zoom);
  mapViews.set(canvas, view);
  const ctx = paintLand(canvas, land, view, w, h, interactive, dark);
  if (!ctx) return [];
  const { lat, lon, scale, aspect } = view;
  const ink = dark ? "#eaf8ff" : "#12233f";
  const x = (v: number) => w / 2 + (v - lon) * scale * aspect;
  const y = (v: number) => h / 2 - (v - lat) * scale;
  const px = (point: Position) => x(point.lon + 360 * Math.round((lon - point.lon) / 360));
  const origins = new Map(points.filter((s) => s.slot === "from").map((s) => [s.booking, s]));
  ctx.strokeStyle = dark ? "#ffda47" : "#14518a";
  ctx.lineWidth = 2.5;
  ctx.setLineDash([6, 6]);
  ctx.lineCap = "round";
  for (const stop of points) {
    const origin = origins.get(stop.booking);
    if (stop.slot !== "to" || !origin) continue;
    const start = px(origin),
      delta = (((stop.lon - origin.lon + 540) % 360) - 180) * scale * aspect;
    for (const offset of [-360, 0, 360]) {
      const shift = offset * scale * aspect;
      ctx.beginPath();
      ctx.moveTo(start + shift, y(origin.lat));
      ctx.lineTo(start + shift + delta, y(stop.lat));
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);
  const drawn = new Set(),
    labels: Pin[] = [];
  const size = interactive ? 44 : 24;
  // Reservar primero el punto que se acaba de centrar desde la lista.
  // El resto se desplaza a una casilla libre cercana, con línea guía.
  const candidates = selected ? [selected, ...points] : points;
  for (const point of candidates) {
    if (drawn.has(point.number)) continue;
    drawn.add(point.number);
    const x = px(point),
      anchorY = y(point.lat);
    if (x < 0 || x > w || anchorY < 0 || anchorY > h) continue;
    const positions = [[x, anchorY]];
    for (const radius of [size, 2 * size, 3 * size]) {
      for (let i = 0; i < 8; i++) {
        const angle = (i * Math.PI) / 4;
        positions.push([x + radius * Math.round(Math.cos(angle)), anchorY + radius * Math.round(Math.sin(angle))]);
      }
    }
    const pos = positions.find(
      ([a, b]) =>
        a >= size / 2 &&
        a <= w - size / 2 &&
        b >= size / 2 &&
        b <= h - size / 2 &&
        labels.every((other) => Math.max(Math.abs(a - other.cx), Math.abs(b - other.cy)) >= size)
    );
    if (!pos && interactive) continue; // Sigue disponible en el índice de paradas.
    const [cx, cy] = pos || positions[0];
    labels.push({ cx, cy, number: point.number, key: point.key });
    if (cx !== x || cy !== anchorY) {
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, anchorY);
      ctx.lineTo(cx, cy);
      ctx.stroke();
      ctx.fillStyle = ink;
      ctx.fillRect(x - 1.5, anchorY - 1.5, 3, 3);
    }
  }
  if (!interactive)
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
  return labels;
}
export function prepare(raw: number[][][]) {
  return raw.map((rings) => {
    let west = 180,
      east = -180,
      north = -90,
      south = 90;
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i += 2) {
        const x = ring[i] / 1000,
          y = ring[i + 1] / 1000;
        west = Math.min(west, x);
        east = Math.max(east, x);
        north = Math.max(north, y);
        south = Math.min(south, y);
      }
    }
    return { rings, west, east, north, south };
  });
}

export function paintLand(
  canvas: HTMLCanvasElement,
  land: Land,
  view: Projection,
  w: number,
  h: number,
  interactive: boolean,
  dark: boolean
) {
  const ratio = Math.min(globalThis.devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.scale(ratio, ratio);

  ctx.fillStyle = dark ? "#142c40" : "#cee8f4";
  ctx.fillRect(0, 0, w, h);
  const { lat, lon, scale, aspect } = view;
  const x = (v: number) => w / 2 + (v - lon) * scale * aspect;
  const y = (v: number) => h / 2 - (v - lat) * scale;
  const north = lat + h / (2 * scale),
    south = lat - h / (2 * scale);
  const west = lon - w / (2 * scale * aspect),
    east = lon + w / (2 * scale * aspect);
  ctx.fillStyle = dark ? "#1d4946" : "#c4dfcb";
  ctx.strokeStyle = dark ? "#31635f" : "#e9f6ea";
  ctx.lineWidth = 4;
  ctx.lineJoin = "round";
  for (let copy = Math.floor((west + 180) / 360); copy <= Math.floor((east + 180) / 360); copy++) {
    const offset = copy * 360;
    for (const polygon of land) {
      if (
        polygon.north < south ||
        polygon.south > north ||
        polygon.east + offset < west ||
        polygon.west + offset > east
      )
        continue;
      ctx.beginPath();
      for (const ring of polygon.rings) {
        for (let i = 0; i < ring.length; i += 2) {
          const px = x(ring[i] / 1000 + offset),
            py = y(ring[i + 1] / 1000);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
      }
      ctx.stroke();
      ctx.fill("evenodd");
    }
  }
  // La malla de meridianos y paralelos mantiene la orientación cuando solo
  // se ve mar o tierra. No se inventan calles ni rutas en vistas urbanas.
  if (interactive) {
    const step = (pixels: number) => {
      const order = 10 ** Math.floor(Math.log10(65 / pixels));
      return order * [1, 2, 5, 10].find((n) => n * order * pixels >= 65)!;
    };
    const dx = step(scale * aspect),
      dy = step(scale);
    ctx.strokeStyle = dark ? "#eaf8ff12" : "#12233f10";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = Math.ceil(west / dx); i <= east / dx; i++) {
      ctx.moveTo(x(i * dx), 0);
      ctx.lineTo(x(i * dx), h);
    }
    for (let i = Math.ceil(Math.max(-90, south) / dy); i <= Math.min(90, north) / dy; i++) {
      ctx.moveTo(0, y(i * dy));
      ctx.lineTo(w, y(i * dy));
    }
    ctx.stroke();
  }

  return ctx;
}
