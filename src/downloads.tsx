import { useEffect, useState } from "react";
import { DeviceLink, DeviceOffer } from "./device/editor";
import { tr, TripI18n } from "./i18n";
import { currentTrip, workspace, dialog, route } from "./workspace";
import { boardingDocuments, documentAudience } from "./departures";
import { titleOf, shortDate, hourOf } from "./format";
import { type CopyState } from "./model";
import { button } from "./ui";
import { renderInto } from "./dom";
import { ensure } from "./client";
import { type Editor } from "./forms";
import { modal } from "./dialog";
import { destinationGuides } from "./booking";
// Opciones de qué incluir en la copia: ideas y notas van en femenino; los costes, en masculino.
function sharingOptions(masculine: boolean) {
  return [
    ["none", masculine ? tr("Ninguno") : tr("Ninguna")],
    ["personal", tr("Solo personales")],
    ["shared", masculine ? tr("Solo compartidos") : tr("Solo compartidas")],
    ["all", masculine ? tr("Personales y compartidos") : tr("Personales y compartidas")],
  ].map(([value, label]) => (
    <option key={value} value={value}>
      {label}
    </option>
  ));
}
function offlineDocuments(selected?: Set<number> | undefined) {
  let position = 0;
  return currentTrip().bookings.flatMap((b) =>
    boardingDocuments(b)
      .filter(() => !selected || selected.has(position++))
      .map((doc) => {
        const title = [
          titleOf(b),
          shortDate(b.date, true),
          hourOf(b),
          b.flightNumber || b.trainNumber,
          doc.name,
          documentAudience(doc),
        ]
          .filter(Boolean)
          .join(" · ");
        return { id: doc.id, label: doc.previous ? tr("Anterior al cambio · {name}", { name: title }) : title };
      })
  );
}
// Guardamos posiciones, nunca nombres, archivos, identificadores de billete ni datos de reserva.
// Si la agenda cambia no se pueden asociar esas posiciones a los documentos actuales.
export const copyKey = (owner: string) => "trippanel.copy.v1." + owner;
export function lastCopy(): CopyState | null {
  try {
    if (!currentTrip().offlineCopy) return null;
    const copy = JSON.parse(localStorage.getItem(copyKey(currentTrip().offlineCopy!.owner)) || "null");
    if (
      !copy ||
      !Number.isFinite(copy.time) ||
      !Number.isFinite(new Date(copy.time).getTime()) ||
      !["ZIP", "HTML"].includes(copy.format) ||
      !Array.isArray(copy.selected) ||
      !copy.selected.every(Number.isSafeInteger)
    )
      return null;
    return { ...copy, stale: copy.version !== currentTrip().offlineCopy!.version };
  } catch {
    return null;
  }
}
function copySummary(copy: CopyState | null) {
  if (!copy) return "";
  const date = new Date(copy.time).toLocaleString(TripI18n.locale(), {
    timeZone: currentTrip().timezone,
    dateStyle: "medium",
    timeStyle: "short",
  });
  const docs = copy.stale || !copy.selected.length ? [] : offlineDocuments(new Set(copy.selected));
  const count = tr("Billetes incluidos · {n}", { n: copy.selected.length });
  return (
    <div className="copy-summary">
      <p>{tr("Última copia generada en este navegador · {format}", { format: copy.format })}</p>
      <p className="metadata">
        {date} · {currentTrip().timezone}
      </p>
      {copy.stale ? (
        <p className="copy-stale">
          <strong>{tr("La agenda o los billetes han cambiado. Descarga una copia nueva.")}</strong>
        </p>
      ) : (
        ""
      )}
      {docs.length ? (
        <details>
          <summary>{count}</summary>
          <ul>
            {docs.map((doc) => (
              <li key={doc.id}>{doc.label}</li>
            ))}
          </ul>
        </details>
      ) : (
        <p>{count}</p>
      )}
      <p className="metadata">
        {tr("Comprueba en Archivos que la descarga terminó y que puedes abrir los billetes sin conexión.")}
      </p>
    </div>
  );
}
// Registration, selection and focus live in the same React tree. Replacing
// the card node behind React's back would strand an active device listener.
export function offlineCard() {
  return <CopyCard key={currentTrip().offlineCopy?.owner} />;
}
function CopyCard() {
  const [, redraw] = useState(0);
  useEffect(() => {
    const refresh = () => redraw((n) => n + 1);
    window.addEventListener("trippanel:receipt", refresh);
    return () => window.removeEventListener("trippanel:receipt", refresh);
  }, []);
  const copy = lastCopy();
  const hint = workspace.airportMode
    ? tr(
        "Antes de salir, descarga y abre la copia con tus billetes. Si pierdes cobertura, abre los archivos guardados en tu dispositivo.",
      )
    : tr("Lleva una copia de la agenda y los billetes que elijas.");
  return (
    <section className="panel stack" data-copy-card="">
      <h2>{tr("Copia sin conexión")}</h2>
      {copySummary(copy) || <p className="muted">{hint}</p>}
      <DeviceLink trip={currentTrip()} />
      <div>{button("offline", copy?.stale ? tr("Actualizar copia") : tr("Guardar copia"))}</div>
    </section>
  );
}
export function refreshCopySummary() {
  window.dispatchEvent(new Event("trippanel:receipt"));
  const summary = dialog.querySelector<HTMLElement>("[data-copy-summary]");
  if (summary) renderInto(summary, copySummary(lastCopy()));
}
function trackCopy(form: Editor, docs: { id: string; label: string }[], submitter: HTMLElement | null) {
  const action = submitter?.getAttribute("formaction") || form.action;
  if (!navigator.onLine || !currentTrip().offlineCopy || action.endsWith("/export.zip")) return;
  const { owner, version } = ensure(currentTrip().offlineCopy);
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0")
  ).join("");
  form.elements.receipt.value = nonce;
  const ids = new Set(new FormData(form).getAll("doc"));
  const selected = docs.flatMap((doc, index) => (ids.has(doc.id) ? [index] : []));
  const format = action.endsWith("/offline") ? "HTML" : "ZIP";
  // El navegador gestiona el fichero directamente, sin cargar el ZIP entero en memoria.
  // El acuse temporal solo confirma que el servidor terminó de generarlo.
  let attempts = 0;
  const timer = setInterval(() => {
    if (++attempts >= 200 || workspace.trip?.offlineCopy?.owner !== owner) {
      clearInterval(timer);
      return;
    }
    try {
      const ack = document.cookie.split("; ").find((value) => value.startsWith("tp_copy=" + nonce + "."));
      if (!ack) return;
      clearInterval(timer);
      document.cookie = "tp_copy=; Path=/; Max-Age=0; SameSite=Strict";
      const [, stamp, generated] = ack.split(".");
      const time = Number(stamp);
      if ((lastCopy()?.time ?? 0) > time) return;
      // Una edición concurrente puede haber cambiado los índices entre la selección y el envío.
      const record = { time, format, selected, version: generated === version ? version : null };
      localStorage.setItem(copyKey(owner), JSON.stringify(record));
      refreshCopySummary();
    } catch {
      clearInterval(timer); // El bloqueo del almacenamiento no debe impedir descargar la agenda.
    }
  }, 300);
}
export function offlineDialog() {
  const summary = (
    <div aria-live="polite" data-copy-summary="">
      {copySummary(lastCopy())}
    </div>
  );
  if (!navigator.onLine) {
    modal(
      tr("Sin conexión"),
      <>
        <DeviceLink trip={currentTrip()} listen={false} />
        {summary}
        <p>
          {tr("Abre la copia que descargaste en Archivos. Para guardar una copia nueva necesitas conexión.")}
        </p>
      </>,
    );
    return;
  }
  const docs = offlineDocuments();
  modal(
    tr("Guardar copia del viaje"),
    <>
      <DeviceOffer trip={currentTrip()} back={offlineDialog} />
      {summary}
      <form className="offline-form" method="get" action={route("/offline.zip")}>
        <input type="hidden" name="receipt" />
        <section className="stack">
          <div>
            <h3>{tr("Agenda y billetes")} · ZIP</h3>
            <p className="metadata">{tr("Los archivos descargados no se pueden revocar a distancia.")}</p>
            <p>
              {tr(
                "Incluye los horarios, conexiones y preparativos que puedes consultar, además de los billetes que selecciones.",
              )}
            </p>
          </div>
          {docs.length ? (
            <>
              <fieldset>
                <legend>{tr("Billetes")}</legend>
                {docs.map((b) => (
                  <label key={b.id} className="check">
                    <input type="checkbox" name="doc" value={b.id} />
                    {b.label}
                  </label>
                ))}
                <p className="metadata" role="status" data-ticket-count=""></p>
              </fieldset>
              <p className="metadata">{tr("Los billetes elegidos pueden incluir datos personales.")}</p>
            </>
          ) : (
            ""
          )}
          <div>
            <p>
              {tr("En Archivos de iPhone, descomprime la carpeta ZIP y abre {page} antes de salir.")
                .split("{page}")
                .map((text, index) => (
                  <span key={index}>
                    {index === 1 && <b>{tr("viaje.html")}</b>}
                    {text}
                  </span>
                ))}
            </p>
            <p className="metadata">{tr("Si cambia un horario, descarga una copia nueva.")}</p>
          </div>
          <div>
            <button type="submit" className="primary">
              {tr("Guardar agenda y billetes (ZIP)")}
            </button>
          </div>
        </section>
        <details className="offline-options">
          <summary>{tr("Opciones de la copia y otros formatos")}</summary>
          <p>
            {tr(
              "Los avisos de cambios cubren la agenda, los billetes y los preparativos. Si modificas los extras, descarga otra copia."
            )}
          </p>
          {currentTrip().bookings.some((b) => b.canPropose) ? (
            <label className="check tall">
              <input type="checkbox" name="schedule" value="1" />
              {tr("Preparar cambios de horario en la copia HTML")}
            </label>
          ) : (
            ""
          )}
          {currentTrip().bookings.some((b) => b.private?.pickupInstructions || b.private?.returnInstructions) ? (
            <label className="check tall">
              <input type="checkbox" name="instructions" value="1" />
              {tr("Incluir instrucciones privadas de recogida y devolución en el HTML")}
            </label>
          ) : (
            ""
          )}
          {destinationGuides(
            <label className="check tall">
              <input type="checkbox" name="guide" value="1" />
              {tr("Incluir la guía de visados y derechos en Filipinas en el HTML")}
            </label>
          )}
          <label className="tall">
            {tr("Ideas para la copia HTML")}
            <select name="ideas">{sharingOptions(false)}</select>
          </label>
          <label className="tall">
            {tr("Notas del viaje que incluir")}
            <select name="notes">{sharingOptions(false)}</select>
          </label>
          {currentTrip().costs?.entries.length ? (
            <label className="tall">
              {tr("Costes que incluir")}
              <select name="costs">{sharingOptions(true)}</select>
            </label>
          ) : (
            ""
          )}
          <label className="check tall">
            <input type="checkbox" name="map" value="1" />
            {tr("Incluir coordenadas y el mapa de la copia HTML")}
          </label>
          <p>
            {tr(
              "El ZIP con JSON contiene los cambios, ideas, preparativos y datos privados de reserva a los que tienes acceso. Las opciones de ideas y edición de horario se aplican a la copia HTML."
            )}
          </p>
          <div className="actions">
            <button type="submit" formAction={route("/offline")}>
              {tr("Descargar copia HTML")}
            </button>
            <button type="submit" formAction={route("/export.zip")}>
              {tr("Descargar ZIP con JSON")}
            </button>
          </div>
        </details>
      </form>
      <form method="get" className="offline-pdf" action={route("/itinerary.pdf")}>
        <fieldset>
          <legend>{tr("Itinerario en PDF")}</legend>
          <p>{tr("Guarda el resumen de horarios para leer o imprimir.")}</p>
          <label>
            {tr("Reservas que incluir")}
            <select name="scope">
              <option value="group">{tr("Todo el grupo")}</option>
              <option value="mine">{tr("Para mí, con mis conexiones")}</option>
            </select>
          </label>
          <label className="check tall">
            <input type="checkbox" name="private" value="1" />
            {tr("Incluir datos privados (localizadores, notas y detalles de mis reservas)")}
          </label>
          <button type="submit">{tr("Descargar itinerario PDF")}</button>
        </fieldset>
      </form>
    </>
  );
  const form = ensure(dialog.querySelector<Editor>(".offline-form"));
  form.addEventListener("submit", (event) => trackCopy(form, docs, event.submitter));
  const count = form.querySelector<HTMLElement>("[data-ticket-count]");
  if (count) {
    const summary = () => {
      const n = form.querySelectorAll<HTMLInputElement>('[name="doc"]:checked').length;
      count.textContent = tr("Billetes seleccionados · {n} de {total}", { n, total: docs.length });
    };
    form.addEventListener("change", (event) => {
      if (event.target instanceof HTMLInputElement && event.target.name === "doc") summary();
    });
    summary();
  }
}
