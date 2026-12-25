import { type Booking, type Fields } from "./model";
import { tr, TripI18n } from "./i18n";
import { minuteText } from "./timing";
import * as TripAtlas from "./atlas";
import { currentTrip, nameOf } from "./workspace";

export function sharedWith(readers: string[], compact = false) {
  const trip = currentTrip();
  const other = readers.filter((id) => id !== trip.me);
  if (!other.length) return tr("Solo tú");
  const withdrawn = new Set(trip.members.filter((m) => m.withdrawn).map((m) => m.id));
  if (other.some((id) => withdrawn.has(id))) {
    const people = other.map((id) =>
      withdrawn.has(id) ? nameOf(id) + " (" + tr("Acceso retirado") + ")" : nameOf(id)
    );
    return tr("Asignado a ti y a {people}", { people: listText(people) });
  }
  if (compact && other.length > 2) return tr("Lo veis tú y {n} personas más", { n: other.length });
  return tr("Compartido con {people}", { people: listText(other.map(nameOf)) });
}

export function bookingText(booking: Booking, key: string) {
  const value = booking[key as keyof Booking];
  return typeof value === "string" ? value : "";
}
export const types: Fields = {
  flight: tr("Vuelo"),
  ferry: tr("Ferry"),
  cruise: tr("Crucero"),
  train: tr("Tren"),
  car: tr("Coche de alquiler"),
  stay: tr("Estancia"),
  transfer: tr("Traslado"),
  ...TripAtlas.visits,
};
export const sources: Fields = {
  assistant: tr("Asistente"),
  pdf: tr("PDF"),
  paste: tr("Texto o enlace"),
  ics: tr("Calendario ICS"),
  csv: tr("Archivo CSV"),
  image: tr("Captura"),
  manual: tr("Formulario"),
  copy: tr("Plan del viaje duplicado"),
  email: tr("Correo"),
};
export const boardingPoints: Record<string, string[][]> = {
  flight: [
    ["departureTerminal", tr("Terminal de salida")],
    ["arrivalTerminal", tr("Terminal de llegada")],
  ],
  ferry: [
    ["departurePier", tr("Muelle de salida")],
    ["arrivalPier", tr("Muelle de llegada")],
  ],
};
export const roles: Fields = {
  reviewer: tr("Revisión"),
  contributor: tr("Aportación"),
  viewer: tr("Lectura"),
};
export const invitationRoles: Fields = {
  viewer: tr("Puede consultar el viaje"),
  contributor: tr("Puede añadir reservas y proponer cambios"),
  reviewer: tr("Puede añadir reservas y aprobar cambios"),
};
export const labels: Fields = {
  proposal: tr("Para revisar"),
  conflict: tr("Discrepancia"),
  offer: tr("Oferta opcional"),
  duplicate: tr("Billete reenviado"),
};
export const mailStates: Fields = {
  ...labels,
  closed: tr("Cerrada"),
  review: tr("Por revisar"),
  ambiguous: tr("Reserva por identificar"),
  automatic: tr("Aplicado por regla"),
  applied: tr("Cambio aprobado"),
  booked: tr("Reserva guardada"),
  "price-alert": tr("Alerta personal de precio"),
  "seat-alert": tr("Alerta personal de asiento"),
  discarded: tr("Descartado"),
  cancelled: tr("Cancelada en TripPanel"),
};
// Los nombres en español identifican la pestaña (estado y dirección); esto es solo lo que se ve.
export const tabLabels = { Hoy: tr("Hoy"), Viaje: tr("Viaje"), Cambios: tr("Cambios"), Billetes: tr("Billetes") };
// Textos fijos que el servidor guarda con cada cambio: se traducen al mostrarlos.
// Los asuntos, remitentes y cuerpos de correos reales se muestran tal cual.
const systemSubjects: Fields = {
  "Cancelación en TripPanel": tr("Cancelación en TripPanel"),
  "Corrección de reserva": tr("Corrección de reserva"),
  "Propuesta de horario": tr("Propuesta de horario"),
  "Propuesta de horario sin conexión": tr("Propuesta de horario sin conexión"),
  "Propuesta anterior sustituida": tr("Propuesta anterior sustituida"),
  "Reprogramación por revisar": tr("Reprogramación por revisar"),
  "Aviso de horario revisado": tr("Aviso de horario revisado"),
  "Reprogramación recibida": tr("Reprogramación recibida"),
  "Horario restaurado": tr("Horario restaurado"),
  "Propuesta reabierta": tr("Propuesta reabierta"),
  "Copia del billete recibida": tr("Copia del billete recibida"),
  "Oferta de cambio recibida": tr("Oferta de cambio recibida"),
  "Horario por contrastar": tr("Horario por contrastar"),
};
export const subjectText = (subject: string) =>
  Object.hasOwn(systemSubjects, subject) ? systemSubjects[subject] : subject;
export const sourceText = (source: string) =>
  String(source ?? "")
    .replace(/^Correo(?= · |$)/, () => tr("Correo"))
    .replace(/^Remitente desconocido(?= · )/, () => tr("Remitente desconocido"))
    .replace(/ · verificado$/, () => " · " + tr("verificado"))
    .replace(/ · sin verificar$/, () => " · " + tr("sin verificar"));
const mailTimes = "Horas que figuran en el correo: ";
export const bodyText = (body: string) =>
  body === "La fuente no indica una hora inequívoca."
    ? tr("La fuente no indica una hora inequívoca.")
    : typeof body === "string" && body.startsWith(mailTimes)
      ? tr("Horas que figuran en el correo: {times}", { times: body.slice(mailTimes.length) })
      : body;
export const titleOf = (b: Pick<Booking, "location" | "from" | "to">) => b.location || `${b.from} → ${b.to}`;
export const hourOf = (b: Pick<Booking, "depart" | "checkIn">) => b.depart || b.checkIn || "";
// El idioma se fija al cargar la página. La agenda y el buscador comparten los formatos.
const longDayFormat = new Intl.DateTimeFormat(TripI18n.locale(), {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const shortDayFormat = new Intl.DateTimeFormat(TripI18n.locale(), {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
export const longDate = (day: string) => longDayFormat.format(new Date(`${day}T12:00:00Z`));
const dayWithoutYear = new Intl.DateTimeFormat(TripI18n.locale(), {
  weekday: "short", day: "numeric", month: "short", timeZone: "UTC",
});
export const shortDate = (day: string, year = false) => {
  if (TripI18n.lang === "de" || TripI18n.lang === "fr") {
    const date = new Date(`${day}T12:00:00Z`);
    return year ? shortDayFormat.format(date) : dayWithoutYear.format(date);
  }
  const parts = Object.fromEntries(
    shortDayFormat.formatToParts(new Date(`${day}T12:00:00Z`)).map((p) => [p.type, p.value.replace(".", "")])
  );
  return `${parts.weekday} ${parts.day} ${parts.month}${year ? " " + parts.year : ""}`;
};
export const spanText = (minutes: number) => minuteText(minutes, true);
const minutesBetween = (from: string, to: string) =>
  Math.round((Date.parse(to + ":00Z") - Date.parse(from + ":00Z")) / 60000);
export const zoneCity = (zone: string) =>
  zone.includes("/")
    ? tr("hora de {city}", { city: zone.split("/").at(-1)!.replaceAll("_", " ") })
    : tr("hora {zone}", { zone });
export const clockSeconds = () => Math.floor(Date.now() / 60000) * 60;
export const countdown = (from: string, to: string, instant: number | null, now: number) => {
  const minutes = instant === null ? minutesBetween(from, to) : (instant - now) / 60;
  if (minutes <= 0) return tr("Ahora");
  return minutes < 1440
    ? tr("En {time}", { time: spanText(minutes) })
    : tr("El {date}", { date: shortDate(to.slice(0, 10)) });
};
// El nombre y el texto siguen en el control. Los pictogramas no se anuncian dos veces.
export const bookingActionName = (title: string, day: string) =>
  tr("Ver reserva · {title} · {date}", { title, date: shortDate(day) });
export const listText = (items: string[]) =>
  new Intl.ListFormat(TripI18n.locale(), { type: "conjunction" }).format(items);
export function receivedStamp(value: string) {
  return new Date(value).toLocaleString(TripI18n.locale(), {
    timeZone: currentTrip().timezone,
    dateStyle: "medium",
    timeStyle: "short",
  });
}
