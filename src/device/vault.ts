import { tr } from "../i18n";

// Only opaque identifiers and freshness information may leave the sealed
// payload. Media lives separately so opening the agenda never decodes a PDF.
type Sealed = { iv: Uint8Array<ArrayBuffer>; bytes: ArrayBuffer };
export interface Profile {
  scope: string;
  salt: Uint8Array<ArrayBuffer>;
  proof: Sealed;
  blocked?: boolean;
}
export interface RecordInfo {
  owner: string;
  scope: string;
  version: string;
  serial: string;
  saved: number;
  drafts: number;
  files: number;
  epoch: number;
  needsReview?: number;
  data: Sealed;
}
export interface Locker {
  profile?: Profile;
  records: RecordInfo[];
}
export const deviceChannel =
  typeof window !== "undefined" && typeof BroadcastChannel === "function"
    ? new BroadcastChannel("trippanel-device-v1")
    : null;
const storeName = "trippanel-travel",
  stores = ["profile", "packs", "files"];
export function supported() {
  try {
    return !!(
      window.isSecureContext &&
      window.crypto?.subtle &&
      typeof window.crypto.randomUUID === "function" &&
      window.indexedDB &&
      "serviceWorker" in navigator &&
      window.caches
    );
  } catch {
    return false;
  }
}
export const unavailable = () =>
  new Error(tr("No se puede acceder al almacenamiento de este navegador. Puedes descargar el ZIP."));
export const conflict = () => new Error(tr("La copia ha cambiado en otra ventana. Vuelve a abrirla."));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const encoder = new TextEncoder(),
  decoder = new TextDecoder();
const domain = (scope: string, name: string) => encoder.encode("trippanel-device:v1:" + scope + ":" + name);
const meta = (r: Omit<RecordInfo, "data">) =>
  [r.owner, r.serial, r.saved, r.version, r.drafts, r.files, r.epoch].join(":");

async function derive(secret: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret.normalize("NFC")),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 600000, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
async function seal(key: CryptoKey, aad: Uint8Array<ArrayBuffer>, plain: ArrayBuffer): Promise<Sealed> {
  const iv = random(12);
  return { iv, bytes: await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad }, key, plain) };
}
async function unseal(key: CryptoKey, aad: Uint8Array<ArrayBuffer>, box: Sealed) {
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: box.iv, additionalData: aad }, key, box.bytes);
}
export async function newProfile(scope: string, secret: string) {
  if (!/^[0-9a-f]{64}$/.test(scope)) throw unavailable();
  if (secret.trim().length < 12) throw new Error(tr("Usa al menos 12 caracteres."));
  const salt = random(16),
    key = await derive(secret, salt);
  const proof = await seal(key, domain(scope, "profile"), encoder.encode("TripPanel").buffer);
  return { profile: { scope, salt, proof }, key };
}
export async function unlock(profile: Profile, secret: string) {
  if (profile.blocked)
    throw new Error(tr("Inicia sesión con la misma cuenta para volver a abrir tus copias."));
  const key = await derive(secret, profile.salt);
  try {
    const proof = await unseal(key, domain(profile.scope, "profile"), profile.proof);
    if (decoder.decode(proof) !== "TripPanel") throw Error();
  } catch {
    throw new Error(tr("No se pudo desbloquear la copia. Comprueba la frase."));
  }
  return key;
}
export async function sealPack(
  key: CryptoKey,
  info: Pick<RecordInfo, "scope" | "owner" | "version" | "saved" | "drafts" | "files" | "epoch">,
  payload: unknown,
): Promise<RecordInfo> {
  const header = {
    scope: info.scope,
    owner: info.owner,
    version: info.version,
    saved: info.saved,
    drafts: info.drafts,
    files: info.files,
    epoch: info.epoch,
    serial: crypto.randomUUID(),
  };
  const data = await seal(
    key,
    domain(header.scope, meta(header)),
    encoder.encode(JSON.stringify(payload)).buffer,
  );
  return { ...header, data };
}
export async function unpack<T>(key: CryptoKey, record: RecordInfo): Promise<T> {
  try {
    return JSON.parse(
      decoder.decode(await unseal(key, domain(record.scope, meta(record)), record.data)),
    ) as T;
  } catch {
    throw new Error(tr("No se pudo leer esta copia. Actualízala cuando tengas conexión."));
  }
}
export function sealFile(key: CryptoKey, scope: string, owner: string, ref: string, bytes: ArrayBuffer) {
  return seal(key, domain(scope, owner + ":" + ref), bytes);
}
const same = (a: Profile, b: Profile) =>
  a.scope === b.scope && a.salt.length === b.salt.length && a.salt.every((x, i) => x === b.salt[i]);

function connect() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(storeName, 1);
    open.onupgradeneeded = () => {
      for (const name of stores) open.result.createObjectStore(name);
    };
    open.onsuccess = () => {
      open.result.onversionchange = () => open.result.close();
      resolve(open.result);
    };
    open.onerror = open.onblocked = () => reject(unavailable());
  });
}
function req<T>(r: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function access<T>(write: boolean, fn: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  const db = await connect();
  try {
    const tx = db.transaction(stores, write ? "readwrite" : "readonly");
    const end = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || unavailable());
    });
    // No unrelated awaits inside the transaction, especially on WebKit.
    try {
      const result = await fn(tx);
      await end;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        /* already closed */
      }
      await end.catch(() => {});
      throw error;
    }
  } finally {
    db.close();
  }
}
const current = (tx: IDBTransaction) => req<Profile | undefined>(tx.objectStore("profile").get(1));
export async function readLocker(): Promise<Locker> {
  return access(false, async (tx) => {
    const [profile, records] = await Promise.all([
      current(tx),
      req<RecordInfo[]>(tx.objectStore("packs").getAll()),
    ]);
    return { profile, records: records.sort((a, b) => b.saved - a.saved) };
  });
}
function check(profile: Profile | undefined, record: RecordInfo | undefined, expected: RecordInfo) {
  if (!profile || profile.blocked || profile.scope !== expected.scope || record?.serial !== expected.serial)
    throw conflict();
}
export async function readFile(key: CryptoKey, record: RecordInfo, index: number, ref: string) {
  const file = await access(false, async (tx) => {
    const [profile, latest, item] = await Promise.all([
      current(tx),
      req(tx.objectStore("packs").get(record.owner)),
      req<Sealed | undefined>(tx.objectStore("files").get([record.owner, index])),
    ]);
    check(profile, latest, record);
    return latest.needsReview == null ? item : undefined;
  });
  if (!file || record.needsReview != null)
    throw new Error(tr("Actualiza la copia para volver a guardar tus billetes."));
  return unseal(key, domain(record.scope, record.owner + ":" + ref), file);
}
function signal(topic: string) {
  window.dispatchEvent(new Event("trippanel:device"));
  if (topic === "identity") window.dispatchEvent(new Event("trippanel:identity"));
  if (topic === "review") window.dispatchEvent(new Event("trippanel:review"));
  deviceChannel?.postMessage(topic);
}
function eraseFiles(tx: IDBTransaction, owner: string) {
  tx.objectStore("files").delete(IDBKeyRange.bound([owner, 0], [owner, Number.MAX_SAFE_INTEGER]));
}
// Compare and swap the envelope, all selected attachments and the account
// binding together. An interrupted update never replaces a working copy.
export async function commit(
  profile: Profile,
  record: RecordInfo,
  expected: RecordInfo | undefined,
  files?: Sealed[],
  create = false,
  keep?: number[],
) {
  if (files && files.length !== record.files) throw unavailable();
  await access(true, async (tx) => {
    const packs = tx.objectStore("packs");
    const [saved, before] = await Promise.all([
      current(tx),
      req<RecordInfo | undefined>(packs.get(record.owner)),
    ]);
    if (saved ? !same(saved, profile) || saved.blocked : !create) throw conflict();
    if (before?.serial !== expected?.serial || profile.scope !== record.scope) throw conflict();
    if (keep) {
      if (
        !before ||
        keep.length !== record.files ||
        (before.needsReview != null && before.needsReview !== record.epoch)
      )
        throw conflict();
      const media = tx.objectStore("files");
      const retained = await Promise.all(
        keep.map((i) => req<Sealed | undefined>(media.get([record.owner, i]))),
      );
      if (retained.some((file) => !file)) throw conflict();
      eraseFiles(tx, record.owner);
      retained.forEach((file, i) => media.put(file, [record.owner, i]));
    } else if (!files && before?.needsReview != null) record.needsReview = before.needsReview;
    if (!saved) tx.objectStore("profile").put(profile, 1);
    if (files) {
      eraseFiles(tx, record.owner);
      files.forEach((file, i) => tx.objectStore("files").put(file, [record.owner, i]));
    }
    packs.put(record, record.owner);
  });
  signal("updated");
}
export async function remove(record: RecordInfo) {
  await access(true, async (tx) => {
    const packs = tx.objectStore("packs");
    const [profile, before, count] = await Promise.all([
      current(tx),
      req(packs.get(record.owner)),
      req(packs.count()),
    ]);
    check(profile, before, record);
    eraseFiles(tx, record.owner);
    packs.delete(record.owner);
    if (count === 1) tx.objectStore("profile").delete(1);
  });
  signal("removed");
}
export async function erase(profile: Profile) {
  await access(true, async (tx) => {
    const saved = await current(tx);
    if (!saved || !same(profile, saved)) throw conflict();
    for (const store of stores) tx.objectStore(store).clear();
  });
  signal("removed");
}
// A different confirmed identity or explicit sign-out clears this device.
// Expiry alone locks it, allowing the same account to recover unsent drafts.
export async function bindProfile(
  scope: string,
  expiredScope?: string,
  logout = false,
  accessList?: Record<string, number>,
) {
  if (!supported()) return;
  const changed = await access(true, async (tx) => {
    const saved = await current(tx);
    if (!saved || (expiredScope && saved.scope !== expiredScope)) return false;
    if (logout || (scope && scope !== saved.scope)) {
      for (const name of stores) tx.objectStore(name).clear();
      return "identity";
    }
    let modified = false,
      review = false;
    if (!!saved.blocked !== !scope) {
      tx.objectStore("profile").put({ ...saved, blocked: !scope }, 1);
      modified = true;
    }
    if (scope && accessList) {
      const packs = tx.objectStore("packs");
      for (const row of await req<RecordInfo[]>(packs.getAll())) {
        if (!Object.hasOwn(accessList, row.owner)) {
          eraseFiles(tx, row.owner);
          packs.delete(row.owner);
          modified = true;
        } else if (
          row.files &&
          row.epoch !== accessList[row.owner] &&
          row.needsReview !== accessList[row.owner]
        ) {
          // A schedule edit also increments the document counter. Suspend access
          // until we can compare each selected file with the authorised trip.
          packs.put({ ...row, needsReview: accessList[row.owner] }, row.owner);
          review = true;
        }
      }
      if (!(await req(packs.count()))) tx.objectStore("profile").delete(1);
    }
    return modified ? "identity" : review ? "review" : false;
  });
  if (changed) signal(changed);
}
// The fragment lets several saved trips share a single viewer. Its
// opaque selector is never sent with the request for the public shell.
export function deviceURL(owner?: string, tickets = false) {
  const target = owner ? "#" + (tickets ? "tickets" : "agenda") + "/" + owner : "";
  return (
    "/device.html?lang=" +
    document.documentElement.lang +
    "&kc_theme=" +
    (document.documentElement.dataset.theme === "dark" ? "dark" : "light") +
    target
  );
}
export async function installViewer() {
  if (!supported()) throw unavailable();
  let timeout = 0;
  const registration = async () => {
    const reg = await navigator.serviceWorker.register("/push-worker.js", {
      scope: "/",
      updateViaCache: "none",
    });
    // A matching registration can still run the notification-only worker.
    // register() alone may return it without fetching the newer script.
    if (reg.active && !reg.installing && !reg.waiting) await reg.update();
    // ready may still resolve to the notification-only worker during an upgrade.
    // Wait for the worker we just registered before sending it a MessagePort.
    const next = reg.installing || reg.waiting;
    if (!next) return (await navigator.serviceWorker.ready).active;
    await new Promise<void>((resolve, reject) => {
      const check = () => {
        if (next.state !== "activated" && next.state !== "redundant") return;
        next.removeEventListener("statechange", check);
        if (next.state === "activated") resolve();
        else reject(unavailable());
      };
      next.addEventListener("statechange", check);
      check();
    });
    return next;
  };
  const sw = await Promise.race([
    registration(),
    new Promise<never>((_, reject) => {
      timeout = window.setTimeout(() => reject(unavailable()), 15000);
    }),
  ]).finally(() => clearTimeout(timeout));
  if (!sw) throw unavailable();
  const channel = new MessageChannel();
  return new Promise<void>((resolve, reject) => {
    const fail = () => {
      channel.port1.close();
      reject(new Error(tr("El visor no está listo. Comprueba la conexión y vuelve a guardar.")));
    };
    const timer = window.setTimeout(fail, 30000);
    channel.port1.onmessage = (e) => {
      clearTimeout(timer);
      channel.port1.close();
      if (e.data?.ok) resolve();
      else fail();
    };
    sw.postMessage({ type: "trippanel:prepare" }, [channel.port2]);
  });
}
