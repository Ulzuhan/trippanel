import { refresh, syncVisibleTrip } from "./navigation";
import { type Position, type Fields, type Idea, type Trip } from "./model";
import { control, form, button } from "./ui";
import { tr } from "./i18n";
import { ensure, api, feedback, showError } from "./client";
import { currentTrip, workspace, me, nameOf, dialog, route } from "./workspace";
import { modal } from "./dialog";
import { bookingText, longDate, shortDate } from "./format";
import { stopShortcut, directions } from "./map";
import { type Editor } from "./forms";
import { LocationPicker } from "./location-picker";
import { useState } from "react";

export function parseCoordinates(data: Fields) {
  if (Boolean(data.lat) !== Boolean(data.lon)) {
    throw new Error(tr("Completa ambas coordenadas o deja las dos vacías."));
  }
  return {
    lat: data.lat === "" ? null : Number(data.lat),
    lon: data.lon === "" ? null : Number(data.lon),
  };
}
function BookingPoint({ initialKey, point }: { initialKey: string; point?: Position }) {
  const [key, setKey] = useState(initialKey);
  const [id, slot] = key.split("/");
  const p = currentTrip().places[id]?.[slot];
  const booking = ensure(currentTrip().bookings.find((b) => b.id === id));
  const [canSave, setCanSave] = useState(Boolean(point || p?.lat != null));
  const stops = workspace.visibleStops.filter((s) => s.editable && s.booking && !s.editKey);
  return form(
    "place",
    <>
      {point && stops.length > 0 ? (
        <label className="full">
          {tr("Parada del viaje")}
          <select name="key" value={key} onChange={(e) => setKey(e.target.value)}>
            {stops.map((s) => (
              <option key={s.key} value={s.key}>
                {s.name} · {s.type} · {s.hour && s.hour + " · "}
                {shortDate(s.day)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="key" value={key} />
      )}
      <input type="hidden" name="version" value={p?.version ?? 0} />
      <input type="hidden" name="revision" value={booking.revision} />
      <LocationPicker
        initial={point || p}
        onValidity={setCanSave}
        lookup={
          !point && p?.lat == null ? { name: bookingText(booking, slot), kind: booking.kind } : undefined
        }
      />
      <small className="full">{tr("Solo verán el punto quienes tengan acceso a la reserva.")}</small>
    </>,
    tr("Guardar ubicación"),
    !canSave
  );
}
export function placeDialog(key: string, point?: Position) {
  if (me().role === "viewer") return;
  if (workspace.planMode === "ideas" && !key.includes("/")) return ideaDialog(key, point);
  const [id, slot] = key.split("/");
  const b = ensure(currentTrip().bookings.find((x) => x.id === id));
  modal(
    point ? tr("Colocar parada") : tr("Ubicar {place}", { place: bookingText(b, slot) }),
    <BookingPoint initialKey={key} point={point} />
  );
}

export function reviewPoint(trip: Trip, data: Fields) {
  const [id, slot] = data.key.split("/");
  const booking = trip.bookings.find((b) => b.id === id);
  if (!booking || !Object.hasOwn(trip.places, id) || trip.me !== currentTrip().me || trip.role === "viewer")
    throw new Error(tr("Parada no disponible."));
  const p = trip.places[id][slot];
  const value = (lat?: number | null, lon?: number | null) =>
    lat == null || lon == null ? tr("Sin ubicación") : lat.toFixed(6) + ", " + lon.toFixed(6);
  const mine = parseCoordinates(data);
  modal(
    tr("La parada ha cambiado"),
    form(
      "place",
      <>
        <div className="full stack">
          <h3>
            {bookingText(booking, slot)} · {shortDate(booking.date)}
          </h3>
          <p>{tr("Otra persona ha editado la parada. Revisa las dos posiciones antes de guardar.")}</p>
          <label className="check">
            <input type="radio" name="decision" value="trip" required />
            <span>
              {tr("Viaje actual")} · {value(p?.lat, p?.lon)}
            </span>
          </label>
          <label className="check">
            <input type="radio" name="decision" value="mine" required />
            <span>
              {tr("Mi punto")} · {value(mine.lat, mine.lon)}
            </span>
          </label>
        </div>
        <input type="hidden" name="key" value={data.key} />
        <input type="hidden" name="version" value={p?.version ?? 0} />
        <input type="hidden" name="revision" value={booking.revision} />
        <input type="hidden" name="lat" value={data.lat} />
        <input type="hidden" name="lon" value={data.lon} />
      </>,
      tr("Confirmar ubicación"),
    ),
  );
}

export function mapClick(point: Position) {
  if (me().role === "viewer") return;
  if (workspace.planMode === "ideas") return ideaDialog("", point);
  const stops = workspace.visibleStops.filter((s) => s.editable && s.booking && !s.editKey);
  const stop =
    stops.find((s) => s.key === workspace.chosenStop && s.key === workspace.selectedStop) ||
    stops.find((s) => s.number === null) ||
    stops.find((s) => s.key === workspace.selectedStop) ||
    stops[0];
  if (stop) placeDialog(stop.key, point);
}

export function ideaDialog(id: string, point?: Position, showMap = false) {
  const i = currentTrip().ideas.find((i) => i.id === id);
  const key = i?.id || crypto.randomUUID();
  modal(
    i ? tr("Editar idea") : tr("Nueva idea"),
    <>
      {form(
        "idea",
        <>
          <input type="hidden" name="id" defaultValue={key} />
          <input type="hidden" name="version" defaultValue={i?.version ?? 0} />
          {control("name", tr("Lugar o plan"), "text", i?.name || "", true)}
          {control("day", tr("Día de la idea"), "date", i?.day || workspace.planDay || currentTrip().date, true)}
          <label className="full">
            {tr("Nota")}
            <textarea name="note" maxLength={1000} defaultValue={i?.note} />
          </label>
          <LocationPicker
            idea
            showMap={showMap}
            initial={point || (i && i.lat != null && i.lon != null ? { lat: i.lat, lon: i.lon } : undefined)}
          />
          <label className="check full">
            <input type="checkbox" name="shared" defaultChecked={Boolean(i?.shared)} />
            {tr("Compartir con todo el grupo")}
          </label>
          {i?.votesYes || i?.votesNo ? (
            <p className="full">{tr("Si modificas este plan, el grupo volverá a votar sobre la nueva versión.")}</p>
          ) : (
            ""
          )}
        </>,
        tr("Guardar idea")
      )}
      {i ? button("remove-idea", tr("Eliminar idea"), "text-btn", id) : ""}
    </>
  );
}
function ideaBallot(idea: Idea) {
  if (!idea.shared) return "";
  const totals = (
    <p>
      {tr("Me apunto")} · {idea.votesYes} &nbsp; {tr("Paso")} · {idea.votesNo}
    </p>
  );
  if (me().role === "viewer") return totals;
  return (
    <>
      {totals}
      <label>
        {tr("Mi voto")}
        <select
          defaultValue={idea.myVote}
          data-idea-vote={idea.id}
          onChange={(event) => voteForIdea(idea, event.currentTarget)}
          data-version={idea.version}
          data-previous={idea.myVote}
          aria-label={tr("Mi voto sobre {name}", { name: idea.name })}
        >
          <option value="">{tr("Sin votar")}</option>
          <option value="yes">{tr("Me apunto")}</option>
          <option value="no">{tr("Paso")}</option>
        </select>
      </label>
    </>
  );
}
export function ideaList(ideas: Idea[]) {
  const byKey = new Map(workspace.visibleStops.map((s) => [s.key, s]));
  const rows = ideas.map((i) => (
    <article key={i.id} className="change" data-agenda-key={i.id}>
      {stopShortcut(ensure(byKey.get(i.id)))}
      <small>
        {longDate(i.day)} · {i.shared ? tr("Compartida por {name}", { name: nameOf(i.owner) }) : tr("Privada")}
      </small>
      <h3>{i.name}</h3>
      {i.note ? <p>{i.note}</p> : ""}
      {ideaBallot(i)}
      <div className="actions">
        {directions({ name: i.name, lat: i.lat, lon: i.lon })}
        {i.owner === currentTrip().me ? button("edit-idea", tr("Editar idea"), "", i.id) : ""}
      </div>
    </article>
  ));
  const writable = me().role !== "viewer";
  return (
    <>
      {writable ? button("edit-idea", tr("Nueva idea"), "primary") : ""}
      {rows.length ? rows : <p className="empty">{tr("Aún no hay ideas en esta vista.")}</p>}
      {writable ? (
        <details className="options">
          <summary>{tr("Recuperar una idea sin conexión")}</summary>
          <p>{tr("Elige el JSON que guardaste al editar la idea en la copia HTML.")}</p>
          {button("import-idea", tr("Importar idea editada"))}
        </details>
      ) : (
        ""
      )}
    </>
  );
}
export async function importIdeaFile(file: File) {
  if (!file?.size || file.size > 24 * 1024) throw new Error(tr("Selecciona un archivo de idea de hasta 24 KiB."));
  let patch;
  try {
    patch = JSON.parse(await file.text());
  } catch {
    throw new Error(tr("El archivo de idea debe ser JSON."));
  }
  if (patch?.format !== "trippanel-idea-v1" || patch.trip !== workspace.trip?.id || patch.member !== currentTrip().me) {
    throw new Error(tr("Selecciona un cambio de idea de este viaje y perfil."));
  }
  return reviewIdeaChanges(patch);
}
export async function reviewIdeaChanges(patch: unknown) {
  const id = currentTrip().id;
  const source = dialog.querySelector<Editor>("form");
  const review = await api<{
    changes: { field: string; current: string | number[]; edited: string | number[]; conflict: boolean }[];
    name: string;
    new: boolean;
    shared: boolean;
    version: number;
  }>(route("/ideas/review"), { patch });
  if (workspace.trip?.id !== id || !dialog.open || !source?.isConnected) return;
  const labels: Fields = { name: tr("Lugar o plan"), day: tr("Día"), note: tr("Nota"), point: tr("Coordenadas") };
  const show = (value: string | number[]) => (Array.isArray(value) ? value.join(", ") : value || tr("Sin indicar"));
  const rows = review.changes.map(
    (c: { field: string; current: string | number[]; edited: string | number[]; conflict: boolean }) => (
      <fieldset key={c.field} className="full">
        <legend>{labels[c.field]}</legend>
        <p>
          {tr("En el viaje")} · {show(c.current)}
        </p>
        <p>
          {tr("En el archivo")} · {show(c.edited)}
        </p>
        {c.conflict ? (
          <label>
            {tr("Elegir valor de {field}", { field: labels[c.field] })}
            <select name={c.field} required>
              <option value="">{tr("Elige qué conservar")}</option>
              <option value="trip">{tr("Mantener el del viaje")}</option>
              <option value="file">{tr("Usar el del archivo")}</option>
            </select>
          </label>
        ) : (
          ""
        )}
      </fieldset>
    )
  );
  const headline = (
    <>
      <h3>{review.name}</h3>
      <p>
        {review.new
          ? tr("Se creará como idea personal.")
          : review.shared
            ? tr("Compartida con el grupo.")
            : tr("Idea personal.")}
      </p>
    </>
  );
  const content = rows.length ? (
    form(
      "idea-apply",
      <>
        {rows}
        {review.shared ? <p>{tr("Si cambias el plan compartido, se reiniciarán sus votos.")}</p> : ""}
      </>,
      tr("Aplicar cambios revisados")
    )
  ) : (
    <p>{tr("El viaje ya contiene estos valores.")}</p>
  );
  modal(
    tr("Revisar idea editada"),
    <>
      {headline}
      {content}
    </>
  );
  const reviewForm = dialog.querySelector<Editor>("form");
  if (reviewForm) reviewForm.ideaReview = { patch, version: review.version };
}

async function voteForIdea(idea: Idea, el: HTMLSelectElement) {
  el.disabled = true;
  try {
    await api(route("/ideas/" + idea.id + "/vote"), {
      choice: el.value || null,
      previous: idea.myVote || null,
      version: idea.version,
    });
    await refresh();
    feedback(el.value ? tr("Voto guardado.") : tr("Voto retirado."));
  } catch (error) {
    el.value = idea.myVote || "";
    await syncVisibleTrip();
    showError(error);
  } finally {
    el.disabled = false;
  }
}
