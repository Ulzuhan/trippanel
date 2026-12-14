import { useState, type SubmitEvent } from "react";
import { download, renderInto } from "./dom";
import { tr } from "./i18n";
import { ScheduleEditor } from "./schedule";
import { DayRoute, type Point } from "./day-route";
import * as atlas from "./atlas";
import { render as flight } from "./flight-status";
import { render as plans } from "./terminal-maps";
import mapGeometry from "../web/terminal-geometry.json";
import type { Booking, Connection, Places, Fields } from "./model";

const owner = document.currentScript instanceof HTMLScriptElement ? document.currentScript.dataset : {};
if (owner.trip && owner.member) {
  for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-schedule]")) {
    button.onclick = () => {
      const host = document.createElement("div");
      button.after(host);
      button.hidden = true;
      renderInto(host, <ScheduleEditor button={button} trip={owner.trip!} member={owner.member!} />);
      host.querySelector<HTMLInputElement>("input[name=time]")?.focus();
    };
  }
}
for (const node of document.querySelectorAll<HTMLElement>("[data-flight-status]")) {
  const { flightStatus, day, originDay } = node.dataset;
  renderInto(node, flight(flightStatus ?? "", day ?? "", originDay ?? ""));
}
for (const node of document.querySelectorAll<HTMLElement>("div")) {
  if (!node.dataset.flightPlans) continue;
  const { booking, places } = JSON.parse(node.dataset.flightPlans!);
  renderInto(node, plans(booking, places, mapGeometry));
}

const mapData = document.getElementById("map-data");
const map: { bookings: Booking[]; places: Places; connections?: Connection[] } = mapData
  ? JSON.parse(mapData.textContent!)
  : { bookings: [], places: {} };
const stops = atlas.bookingStops(map.bookings, map.places);
const select = document.querySelector<HTMLSelectElement>("#offline-day");
const canvas = document.querySelector<HTMLCanvasElement>("#offline-map");
const table = document.getElementById("offline-stops");
if (mapData && canvas && table && select) {
  const land = atlas.prepare(JSON.parse(document.getElementById("map-land")!.textContent!));
  const paint = () => {
    const visible = atlas.markers(atlas.stopsOnDay(stops, select.value));
    renderInto(
      table,
      visible.map((p) => (
        <li key={p.key}>
          {[
            p.number === null ? tr("Sin coordenadas") : String(p.number),
            p.day,
            p.hour,
            p.type === tr("Escala") || p.type === tr("Cierre de equipaje") ? p.type : "",
            p.name,
          ]
            .filter(Boolean)
            .join(" · ")}
        </li>
      ))
    );
    canvas.hidden = !visible.some((p) => p.number !== null);
    if (!canvas.hidden) atlas.draw(canvas, visible, land);
  };
  select.addEventListener("change", paint);
  addEventListener("resize", paint);
  paint();
}
const route = document.querySelector("#offline-route div");
if (route) {
  const points: Point[] = [...stops];
  for (const p of document.querySelectorAll<HTMLElement>("#trip-ideas article [data-lat]")) {
    const idea = p.closest("article")!;
    points.push({
      key: "idea/" + points.length,
      type: "Idea",
      name: idea.querySelector("h3")!.textContent!,
      day: idea.querySelector("time")!.textContent!,
      lat: Number(p.dataset.lat),
      lon: Number(p.dataset.lon),
    });
  }
  route
    .closest("details")!
    .addEventListener(
      "toggle",
      () =>
        renderInto(route, <DayRoute points={points} initialDay={select?.value} connections={map.connections} />),
      { once: true }
    );
}
const checklist = document.getElementById("offline-checklist");
const save = document.querySelector<HTMLButtonElement>("#save-checklist");
if (checklist && save) {
  const changed = () =>
    [...checklist.querySelectorAll<HTMLInputElement>("input[data-id]")].filter(
      (i) => i.checked !== i.defaultChecked
    );
  checklist.onchange = () => {
    save.disabled = !changed().length;
  };
  save.onclick = () => {
    const { trip, member } = checklist.dataset;
    const items = changed().map((i) => ({
      id: i.dataset.id,
      done: i.checked,
      version: Number(i.dataset.version),
    }));
    download(tr("cambios-preparativos.json"), { format: "trippanel-checklist-v1", trip, member, items });
  };
}
const notes = document.getElementById("trip-notes");
if (notes)
  for (const input of notes.querySelectorAll("textarea")) {
    const button = input.closest("article")!.querySelector("button")!;
    input.oninput = () => {
      button.disabled = !input.value.trim() || input.value === input.defaultValue;
    };
    button.onclick = () => {
      const { trip, member } = notes.dataset,
        { id, version } = input.dataset;
      download(tr("nota-{id}.json", { id }), {
        format: "trippanel-note-v1",
        trip,
        member,
        id,
        version: Number(version),
        body: input.value,
      });
    };
  }
interface IdeaDraft {
  name?: string;
  day?: string;
  note?: string;
  point?: number[] | null;
}
function IdeaEditor({ section, button }: { section: HTMLElement; button: HTMLButtonElement }) {
  const [message, setMessage] = useState("");
  const isNew = button.hasAttribute("data-new");
  const [id] = useState(() => (isNew ? crypto.randomUUID() : button.dataset.id));
  const { trip, member, points, day } = section.dataset;
  const base: IdeaDraft = {};
  if (!isNew) {
    const item = button.closest("article")!;
    base.name = item.querySelector("h3")!.textContent!;
    base.day = item.querySelector("time")!.textContent!;
    base.note = item.querySelector("[data-note]")!.textContent!;
    const p = item.querySelector<HTMLElement>("[data-lat]");
    if (points === "1") base.point = p ? [Number(p.dataset.lat), Number(p.dataset.lon)] : null;
  }
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget)) as Fields;
    const values: IdeaDraft = { name: fields.name.trim(), day: fields.day, note: fields.note.trim() };
    if (!values.name) {
      setMessage(tr("Escribe el nombre de la idea."));
      return;
    }
    if (points === "1") {
      if (Boolean(fields.lat) !== Boolean(fields.lon)) {
        setMessage(tr("Completa ambas coordenadas o deja las dos vacías."));
        return;
      }
      values.point = fields.lat ? [Number(fields.lat), Number(fields.lon)] : null;
    }
    const edits: Record<string, unknown> = {},
      previous: Record<string, unknown> = {};
    for (const key of Object.keys(values) as (keyof IdeaDraft)[]) {
      if (isNew || JSON.stringify(base[key]) !== JSON.stringify(values[key])) {
        edits[key] = values[key];
        if (!isNew) previous[key] = base[key];
      }
    }
    if (!Object.keys(edits).length) {
      setMessage(tr("Esta idea sigue igual que en la copia."));
      return;
    }
    download("idea-" + id + ".json", {
      format: "trippanel-idea-v1",
      trip,
      member,
      id,
      version: isNew ? 0 : Number(button.dataset.version),
      base: previous,
      edits,
    });
    setMessage(tr("Archivo preparado. Impórtalo en Ideas cuando vuelvas a tener conexión."));
  }
  return (
    <form onSubmit={submit}>
      <fieldset>
        <legend>{isNew ? tr("Nueva idea personal") : tr("Editar {name}", { name: base.name })}</legend>
        <p>
          <label>
            {tr("Lugar o plan")} <input name="name" maxLength={160} defaultValue={base.name} required autoFocus />
          </label>
        </p>
        <p>
          <label>
            {tr("Día de la idea")} <input type="date" name="day" defaultValue={base.day || day} required />
          </label>
        </p>
        <p>
          <label>
            {tr("Nota")} <textarea name="note" maxLength={1000} rows={3} defaultValue={base.note} />
          </label>
        </p>
        {points === "1" && (
          <>
            <p>
              <label>
                {tr("Latitud")}{" "}
                <input name="lat" type="number" min="-90" max="90" step="any" defaultValue={base.point?.[0]} />
              </label>
            </p>
            <p>
              <label>
                {tr("Longitud")}{" "}
                <input name="lon" type="number" min="-180" max="180" step="any" defaultValue={base.point?.[1]} />
              </label>
            </p>
          </>
        )}
        <button type="submit">{tr("Guardar archivo de la idea")}</button>
        <p role="status">{message}</p>
      </fieldset>
    </form>
  );
}
const ideas = document.getElementById("trip-ideas");
if (ideas)
  for (const button of ideas.querySelectorAll<HTMLButtonElement>("button[data-version],button[data-new]")) {
    button.onclick = () => {
      const host = document.createElement("div");
      button.before(host);
      if (!button.hasAttribute("data-new")) button.hidden = true;
      renderInto(host, <IdeaEditor section={ideas} button={button} />);
    };
  }

// Los horarios y las rutas se pueden leer también en visores sin JavaScript.
// Las fechas UTC las calcula el servidor con la zona del viaje y el cambio de hora.
const panel = document.getElementById("offline-next");
if (panel) {
  // Algunos visores de Android envían enlaces relativos de content: a otra aplicación.
  // Activar los enlaces solo al abrir directamente el archivo extraído.
  if (location.protocol === "file:") {
    for (const link of document.querySelectorAll<HTMLAnchorElement>("a[data-file]"))
      link.setAttribute("href", link.dataset.file!);
  }
  const events = Array.from(document.querySelectorAll<HTMLElement>("[data-moments]"), (row) =>
    (JSON.parse(row.dataset.moments!) as [number, string][]).map(([instant, label]) => ({ instant, label, row }))
  )
    .flat()
    .sort((a, b) => a.instant - b.instant);
  const en = document.documentElement.lang === "en";
  let previous: (typeof events)[number] | undefined;
  const refresh = () => {
    const now = Math.floor(Date.now() / 60000);
    const next = events.find((event) => event.instant >= now);
    panel.hidden = !next;
    if (!next) return;
    const minutes = next.instant - now;
    const wait =
      minutes === 0
        ? en
          ? "now"
          : "ahora"
        : minutes < 60
          ? new Intl.RelativeTimeFormat(en ? "en" : "es").format(minutes, "minute")
          : minutes < 1440
            ? (en ? "in " : "en ") +
              Math.floor(minutes / 60) +
              " h " +
              String(minutes % 60).padStart(2, "0") +
              " min"
            : "";
    panel.querySelector("strong")!.textContent = [next.label, wait].filter(Boolean).join(" · ");
    if (previous === next) return;
    previous = next;
    panel.querySelector("h2")!.textContent = next.row.dataset.title!;
    panel.querySelector("p")!.textContent = next.row.querySelector("p")!.textContent;
    const action = panel.querySelector("a")!;
    if (location.protocol === "content:") {
      action.hidden = true;
      return;
    }
    const files = [...next.row.querySelectorAll("a[download], a[href^='adjuntos/'], a[href^='#billete-']")];
    const current = files.filter((file) => !file.closest("[data-previous]"));
    const only = current.length === 1 ? current[0] : files.length === 1 ? files[0] : null;
    const direct = only?.getAttribute("href")?.startsWith("adjuntos/");
    action.href = direct
      ? only!.getAttribute("href")!
      : "#" + (files.length ? next.row.querySelector('[id^="adjuntos-"]')!.id : next.row.id);
    action.textContent =
      direct && only!.closest("[data-previous]")
        ? en
          ? "Open ticket from before the change"
          : "Abrir billete anterior al cambio"
        : direct
          ? en
            ? "Open saved ticket"
            : "Abrir billete guardado"
          : files.length
            ? en
              ? "Go to saved tickets"
              : "Ir a los billetes guardados"
            : en
              ? "View itinerary"
              : "Ver en la agenda";
  };
  refresh();
  window.setInterval(refresh, 60000);
  document.addEventListener("visibilitychange", refresh);
}
