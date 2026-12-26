import { locale, tr } from "../i18n";
import type { Booking, Places, Trip, Session } from "../model";
import type { Patch, Schedule } from "../schedule";
import {
  bindProfile,
  commit,
  conflict,
  installViewer,
  newProfile,
  readLocker,
  sealPack,
  sealFile,
  unlock,
  unpack,
  type Locker,
  type Profile,
  type RecordInfo,
} from "./vault";

export interface Ticket {
  booking: string;
  id: string;
  name: string;
  previous: boolean;
  version: number;
  ref: string;
  mime: string;
}
export interface Draft {
  kind: string;
  title: string;
  original: Schedule;
  patch: Patch;
}
export interface Pack {
  trip: string;
  member: string;
  title: string;
  timezone: string;
  bookings: Booking[];
  places: Places;
  tickets: Ticket[];
  drafts: Draft[];
  outdated?: boolean;
  withdrawn?: boolean;
}

export const titleOf = (b: Booking) => b.location || [b.from, b.to].filter(Boolean).join(" → ") || b.provider;
export const service = (b: Booking) =>
  [b.provider, b.flightNumber || b.trainNumber || b.ship].filter(Boolean).join(" · ");
export const stamp = (time: number) =>
  new Date(time).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });
export function age(time: number, now = Date.now()) {
  const minutes = Math.floor((now - time) / 60000);
  if (minutes < 1) return tr("ahora mismo");
  const fmt = new Intl.RelativeTimeFormat(locale(), { numeric: "always" });
  return minutes < 60
    ? fmt.format(-minutes, "minute")
    : minutes < 1440
      ? fmt.format(-Math.floor(minutes / 60), "hour")
      : fmt.format(-Math.floor(minutes / 1440), "day");
}
export const personal = (t: Trip) => t.bookings.filter((b) => !b.cancelled && b.travelers?.includes(t.me));
export function ticketsFor(t: Trip) {
  return personal(t).flatMap((b) => {
    const original = b.private?.attachment
      ? [{ id: b.id, name: tr("Billete original"), version: 0, previous: !!(b.ticketChanged ?? b.revision) }]
      : [];
    return [...original, ...(b.private?.documents || [])].map((d) => ({
      id: d.id,
      name: d.name,
      booking: b.id,
      version: d.version,
      previous: !!d.previous,
    }));
  });
}
// Use an allowlist. Even within the encrypted copy there is no session,
// inbox, companion list, record locator, personal note or third-party link.
function project(b: Booking): Booking {
  const {
    id,
    kind,
    date,
    from,
    to,
    location,
    arriveDate,
    depart,
    arrive,
    bagDropDate,
    bagDropCloses,
    checkIn,
    checkOutDate,
    provider,
    platform,
    flightNumber,
    trainNumber,
    ship,
    revision,
    canPropose,
    arrivalTimezone,
    departureTimezone,
    departurePier,
    arrivalPier,
    departureTerminal,
    arrivalTerminal,
  } = b;
  const out: Booking = {
    id,
    kind,
    date,
    from,
    to,
    location,
    arriveDate,
    depart,
    arrive,
    bagDropDate,
    bagDropCloses,
    checkIn,
    checkOutDate,
    provider,
    platform,
    flightNumber,
    trainNumber,
    ship,
    revision,
    canPropose,
    arrivalTimezone,
    departureTimezone,
    departurePier,
    arrivalPier,
    departureTerminal,
    arrivalTerminal,
    trackingNumber: "",
    trackingDate: "",
    source: "",
    travelers: [],
    contributor: "",
  };
  if (b.portCall) {
    const { next, overlap, date, depart } = b.portCall;
    out.portCall = { next, overlap, date, depart };
  }
  return out;
}
export function snapshot(t: Trip, tickets: Ticket[], drafts: Draft[]): Pack {
  const bookings = personal(t).map(project),
    places: Places = {};
  for (const b of bookings) {
    for (const key of ["from", "to", "location"]) {
      const point = t.places?.[b.id]?.[key];
      if (!point) continue;
      const { lat, lon, suggested, category, version } = point;
      (places[b.id] ??= {})[key] = { lat, lon, suggested, category, version };
    }
  }
  return {
    trip: t.id,
    member: t.me,
    title: t.title,
    timezone: t.timezone,
    bookings,
    places,
    tickets,
    drafts,
  };
}
export const staleMessage = () => tr("El viaje ha cambiado. Actualiza la vista antes de guardar.");
export const sessionMessage = () => tr("La sesión ha cambiado.");
export const reconnect = () => tr("Sin respuesta de TripPanel. Comprueba la conexión y vuelve a intentarlo.");
export class ResponseError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function request<T>(
  path: string,
  options: { body?: unknown; binary?: boolean; signal?: AbortSignal; timeout?: number } = {},
): Promise<T> {
  const ctl = new AbortController();
  const cancel = () => ctl.abort();
  options.signal?.throwIfAborted();
  const timer = window.setTimeout(cancel, options.timeout ?? (options.binary ? 30000 : 10000));
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    const res = await fetch(path, {
      cache: "no-store",
      redirect: "error",
      credentials: "same-origin",
      signal: ctl.signal,
      ...(options.body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(options.body),
          }
        : {}),
    });
    const mime = (res.headers.get("content-type") || "").split(";")[0];
    if (!res.ok) {
      const msg = mime === "application/json" ? (await res.json()).error : "";
      throw new ResponseError(res.status, msg || reconnect());
    }
    if (options.binary) {
      if (!["application/pdf", "image/png", "image/jpeg"].includes(mime))
        throw new ResponseError(422, tr("No se puede abrir este billete."));
      const bytes = await res.arrayBuffer();
      if (!bytes.byteLength || bytes.byteLength > 4 * 1024 * 1024)
        throw new ResponseError(422, tr("No se puede abrir este billete."));
      return { bytes, mime } as T;
    }
    if (mime !== "application/json") throw new TypeError(reconnect());
    return await res.json();
  } catch (error) {
    if (error instanceof ResponseError) throw error;
    throw new TypeError(reconnect());
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
  }
}
export async function verify(scope: string, signal?: AbortSignal) {
  const session = await request<Session>("/api/session?device=1", { signal, timeout: 3500 }).catch(
    async (error) => {
      if (error instanceof ResponseError && error.status === 401 && !signal?.aborted)
        await bindProfile("", scope);
      throw error;
    },
  );
  signal?.throwIfAborted();
  await bindProfile(session.deviceProfile || "", scope, false, session.deviceTrips);
  if (!scope || session.deviceProfile !== scope) throw new ResponseError(401, sessionMessage());
  return session;
}
export const routeFor = (trip: string) => "/api/trips/" + encodeURIComponent(trip);
export async function inspect(
  pack: Pick<Pack, "trip" | "member">,
  record: Pick<RecordInfo, "owner" | "scope" | "version">,
  signal?: AbortSignal,
) {
  const session = await verify(record.scope, signal);
  if (!session.deviceTrips || !Object.hasOwn(session.deviceTrips, record.owner))
    throw new ResponseError(404, tr("Viaje no disponible."));
  const t = await request<Trip>(routeFor(pack.trip) + "?drafts=first", { signal });
  if (t.id !== pack.trip || t.me !== pack.member || t.offlineCopy?.owner !== record.owner)
    throw new ResponseError(403, sessionMessage());
  return t;
}

export interface Saved {
  profile: Profile;
  record: RecordInfo;
  key: CryptoKey;
  pack: Pack;
}
export async function openPack(profile: Profile, key: CryptoKey, record: RecordInfo): Promise<Saved> {
  const pack = await unpack<Pack>(key, record);
  if (
    profile.scope !== record.scope ||
    pack.tickets.length !== record.files ||
    pack.drafts.length !== record.drafts
  )
    throw conflict();
  return { profile, key, pack, record };
}
// Do not refresh any schedule from the network here. A pending edit needs its
// original base. Only revoke changed media and attach the server's warning.
export function checkedTickets(t: Trip, tickets: Ticket[]) {
  const accessible = new Map(ticketsFor(t).map((d) => [d.id, d]));
  const retained: Ticket[] = [],
    keep: number[] = [];
  tickets.forEach((file, index) => {
    const current = accessible.get(file.id);
    if (current && current.booking === file.booking && current.version === file.version) {
      retained.push({ ...file, previous: current.previous });
      keep.push(index);
    }
  });
  return { tickets: retained, keep };
}
export async function reconcile(saved: Saved, t: Trip, signal: AbortSignal): Promise<Saved> {
  const { key, profile, pack: prior, record: old } = saved;
  if (t.offlineCopy?.owner !== old.owner || t.id !== prior.trip || t.me !== prior.member) throw conflict();
  const outdated = t.offlineCopy.version !== old.version;
  const epoch = t.documentVersion ?? 0;
  const review = old.needsReview != null || epoch !== old.epoch;
  if (!review && !!prior.outdated === outdated) return saved;
  const { tickets, keep } = checkedTickets(t, prior.tickets);
  const pack = {
    ...prior,
    tickets,
    outdated,
    withdrawn: prior.withdrawn || tickets.length !== prior.tickets.length,
  };
  const record = await sealPack(key, { ...old, files: tickets.length, epoch }, pack);
  signal.throwIfAborted();
  await commit(profile, record, old, undefined, false, keep);
  return { profile, key, record, pack };
}

export async function updateDrafts(saved: Saved, drafts: Draft[]): Promise<Saved> {
  const { profile, key, record: old } = saved;
  const pack = { ...saved.pack, drafts };
  const record = await sealPack(key, { ...old, drafts: drafts.length }, pack);
  await commit(profile, record, old);
  return { profile, key, record, pack };
}
export async function preparePack(
  t: Trip,
  scope: string,
  locker: Locker,
  secret: string | CryptoKey,
  selection: Set<string>,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const meta = t.offlineCopy;
  if (!meta || !scope || !personal(t).length) throw new Error(staleMessage());
  if (locker.profile && locker.profile.scope !== scope) throw conflict();
  const { owner, version } = meta;
  const prior = locker.records.find((r) => r.owner === owner);
  const { profile, key } = locker.profile
    ? {
        profile: locker.profile,
        key: typeof secret === "string" ? await unlock(locker.profile, secret) : secret,
      }
    : await newProfile(scope, String(secret));
  const drafts = prior ? (await openPack(profile, key, prior)).pack.drafts : [];
  const check = async () => {
    const current = await inspect({ trip: t.id, member: t.me }, { ...meta, scope }, signal);
    if (current.offlineCopy?.version !== version || current.documentVersion !== t.documentVersion)
      throw new Error(staleMessage());
  };
  await check();
  await installViewer();
  const files = [],
    tickets: Ticket[] = [];
  let total = 0;
  for (const ticket of ticketsFor(t).filter((d) => selection.has(d.id))) {
    const { bytes, mime } = await request<{ bytes: ArrayBuffer; mime: string }>(
      routeFor(t.id) + "/documents/" + encodeURIComponent(ticket.id),
      { binary: true, signal },
    );
    total += bytes.byteLength;
    if (total > 32 * 1024 * 1024)
      throw new Error(tr("Los billetes superan 32 MiB. Selecciona menos archivos."));
    const ref = crypto.randomUUID();
    files.push(await sealFile(key, scope, owner, ref, bytes));
    tickets.push({ ...ticket, mime, ref });
    progress(files.length);
  }
  if (tickets.length !== selection.size) throw new Error(staleMessage());
  const pack = snapshot(t, tickets, drafts);
  const record = await sealPack(
    key,
    {
      owner,
      scope,
      version,
      drafts: drafts.length,
      files: files.length,
      saved: Date.now(),
      epoch: t.documentVersion ?? 0,
    },
    pack,
  );
  await check();
  signal.throwIfAborted();
  await commit(profile, record, prior, files, !locker.profile);
  return record;
}
export async function matchingLocker(scope: string) {
  const locker = await readLocker();
  if (locker.profile && (locker.profile.scope !== scope || locker.profile.blocked)) throw conflict();
  return locker;
}
