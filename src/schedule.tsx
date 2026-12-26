import { tr } from "./i18n";
import type { Booking, Fields } from "./model";
import { download } from "./dom";
import { useState, type SubmitEvent } from "react";
export function labels(kind: string): Fields {
  if (kind === "stay") return { start: tr("Entrada"), checkout: tr("Fecha de salida del alojamiento") };
  if (kind === "car") return { start: tr("Recogida"), end: tr("Devolución") };
  if (kind === "restaurant" || kind === "activity") return { start: tr("Inicio"), end: tr("Fin") };
  return { start: tr("Salida"), end: tr("Llegada"), bagDrop: tr("Cierre de equipaje") };
}

// Rótulos completos de los campos: en inglés no se pueden montar con «Fecha de » + etiqueta.
function captions(kind: string): Fields {
  if (kind === "stay") return { date: tr("Fecha de entrada"), time: tr("Hora de entrada") };
  if (kind === "car")
    return {
      date: tr("Fecha de recogida"),
      time: tr("Hora de recogida"),
      arrive: tr("Hora de devolución"),
      arriveDate: tr("Fecha de devolución (si cambia el día)"),
    };
  if (kind === "restaurant" || kind === "activity")
    return {
      date: tr("Fecha de inicio"),
      time: tr("Hora de inicio"),
      arrive: tr("Hora de fin"),
      arriveDate: tr("Fecha de fin (si cambia el día)"),
    };
  return {
    date: tr("Fecha de salida"),
    time: tr("Hora de salida"),
    arrive: tr("Hora de llegada"),
    arriveDate: tr("Fecha de llegada (si cambia el día)"),
  };
}

export function describe(value: string | string[]) {
  if (!Array.isArray(value)) return value || tr("Sin indicar");
  const [day, clock] = value;
  if (!day && !clock) return tr("Sin indicar");
  return [day || tr("Día de inicio"), clock || tr("Hora pendiente")].join(" · ");
}

export interface Schedule {
  start: string[];
  end?: string[];
  checkout?: string;
  bagDrop?: string[];
}
export function fromBooking(b: Booking): Schedule {
  const schedule: Schedule = { start: [b.date, b.checkIn || b.depart || ""] };
  if (b.kind === "stay") schedule.checkout = b.checkOutDate || "";
  else schedule.end = [b.arriveDate || "", b.arrive || ""];
  if (b.kind === "flight") schedule.bagDrop = [b.bagDropDate || "", b.bagDropCloses || ""];
  return schedule;
}
export function Controls({ kind, schedule }: { kind: string; schedule: Schedule }) {
  const text = labels(kind),
    caption = captions(kind);
  function input(name: string, label: string, type: string, value: string, required = false) {
    return (
      <label>
        {label}
        <input {...{ name, type, required }} defaultValue={value} />
      </label>
    );
  }
  return (
    <>
      {input("date", caption.date, "date", schedule.start[0], true)}
      {input("time", caption.time, "time", schedule.start[1], !["transfer", "stay", "restaurant", "activity"].includes(kind))}
      {schedule.end && (
        <>
          {input("arrive", caption.arrive, "time", schedule.end[1], kind === "car" || kind === "cruise")}
          {input("arriveDate", caption.arriveDate, "date", schedule.end[0])}
        </>
      )}
      {schedule.checkout !== undefined && input("checkOutDate", text.checkout, "date", schedule.checkout)}
      {schedule.bagDrop && (
        <>
          {input("bagDropCloses", text.bagDrop, "time", schedule.bagDrop[1])}
          {input("bagDropDate", tr("Fecha del cierre si es el día anterior"), "date", schedule.bagDrop[0])}
        </>
      )}
    </>
  );
}
export interface Source {
  trip: string;
  member: string;
  booking: string;
  version: number;
}
export type Patch = Source & {
  format: "trippanel-schedule-v1";
  reason: string;
  base: Partial<Schedule>;
  edits: Partial<Schedule>;
};
export function buildPatch(source: Source, kind: string, original: Schedule, values: Fields): Patch {
  const { date, time, arriveDate, arrive, checkOutDate, bagDropDate, bagDropCloses, reason } = values;
  const next: Schedule = { start: [date, time] };
  if (original.end) {
    next.end = [arriveDate, arrive];
    const begin = date + "T" + time,
      end = (arriveDate || date) + "T" + arrive;
    const strict = ["car", "restaurant", "activity", "cruise"].includes(kind);
    if ((arriveDate && !arrive) || (time && arrive && (end < begin || (strict && end === begin)))) {
      throw new Error(tr("Comprueba la fecha y la hora de fin respecto al inicio."));
    }
  }
  if ("checkout" in original) next.checkout = checkOutDate;
  if (original.bagDrop) next.bagDrop = [bagDropDate, bagDropCloses];
  const daysBefore = bagDropDate ? (Date.parse(date) - Date.parse(bagDropDate)) / 86400000 : 0;
  if (
    (checkOutDate && checkOutDate <= date) ||
    (bagDropDate && !bagDropCloses) ||
    ![0, 1].includes(daysBefore) ||
    (!daysBefore && bagDropCloses && bagDropCloses > time)
  ) {
    throw new Error(tr("Comprueba las fechas de la estancia o el cierre de equipaje."));
  }
  const base: Record<string, unknown> = {},
    edits: Record<string, unknown> = {};
  for (const key of Object.keys(next) as (keyof Schedule)[])
    if (JSON.stringify(next[key]) !== JSON.stringify(original[key])) {
      base[key] = original[key];
      edits[key] = next[key];
    }
  if (!Object.keys(edits).length || !reason.trim()) {
    throw new Error(tr("Indica el nuevo horario y el motivo del cambio."));
  }

  return { ...source, format: "trippanel-schedule-v1", reason: reason.trim(), base, edits };
}
export function ScheduleEditor({
  button,
  trip,
  member,
}: {
  button: HTMLButtonElement;
  trip: string;
  member: string;
}) {
  const original: Schedule = JSON.parse(button.dataset.schedule!);
  const kind = button.dataset.kind!;
  const [message, setMessage] = useState("");
  function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget)) as Fields;
    const booking = button.dataset.booking!;
    try {
      const patch = buildPatch(
        { trip, member, booking, version: Number(button.dataset.version) },
        kind,
        original,
        values,
      );
      download(tr("horario-{booking}.json", { booking }), patch);
    } catch (error) {
      setMessage((error as Error).message);
      return;
    }
    setMessage(tr("Archivo preparado. Al recuperar la conexión, abre Cambios → Importar horario."));
  }
  return (
    <form onSubmit={save}>
      <fieldset>
        <legend>{button.closest("li")?.querySelector("h2")?.textContent}</legend>
        <Controls kind={kind} schedule={original} />
        <label>
          {tr("Motivo o fuente")}
          <input name="reason" type="text" required maxLength={160} />
        </label>
        <p />
        <button type="submit">{tr("Guardar archivo del horario")}</button>
        <p role="status">{message}</p>
      </fieldset>
    </form>
  );
}
