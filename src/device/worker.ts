// This is the existing Web Push registration. A push subscription alone must
// never download a map or a PDF viewer or start saving private resources.
export {};
declare const __DEVICE_FILES__: Record<string, string>;
const assets = __DEVICE_FILES__;
const scope = globalThis as typeof globalThis & ServiceWorkerGlobalScope;
const origin = scope.location.origin;
const family = "trippanel-travel-v1:";
const cacheName =
  family +
  Object.values(assets)
    .map((hash) => hash.slice(0, 12))
    .join("");
const start = "/device.html";
const local = (path: string) => new URL(path, origin).href;
let installing: Promise<void> | undefined;
async function verified(path: string) {
  const url = local(path);
  const response = await fetch(url, {
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok || response.url !== url || response.status !== 200) throw Error("viewer asset");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer()));
  if (Array.from(digest, (x) => x.toString(16).padStart(2, "0")).join("") !== assets[path])
    throw Error("viewer revision");
  return response;
}
const paths = Object.keys(assets);
const pages = paths.filter((p) => p !== start);
async function present(cache: Cache) {
  return new Set((await cache.keys()).map((r) => r.url));
}
async function installViewer() {
  const cache = await caches.open(cacheName);
  const prior = await present(cache);
  // Verify the complete download before starting any writes. A rejected
  // install must not leave concurrent Cache.put calls racing a WebKit retry.
  // Commit the public HTML last and keep the previous revision until then.
  const missing = [...pages, start].filter((p) => !prior.has(local(p)));
  if (!missing.length) return;
  const responses = await Promise.all(missing.map(verified));
  for (const [index, path] of missing.entries()) {
    if (path === start) {
      const stored = await present(cache);
      if (pages.some((p) => !stored.has(local(p)))) throw Error("incomplete viewer");
    }
    await cache.put(local(path), responses[index]);
  }
  const complete = await present(cache);
  if (paths.some((p) => !complete.has(local(p)))) throw Error("incomplete viewer");
}
function prepare() {
  return (installing ??= installViewer().finally(() => {
    installing = undefined;
  }));
}
async function ready() {
  if (!(await caches.has(cacheName))) return false;
  const complete = await present(await caches.open(cacheName));
  return paths.every((p) => complete.has(local(p)));
}
scope.addEventListener("install", (event: ExtendableEvent) => {
  // With a previous viewer, keep that worker installed if the update fails.
  event.waitUntil(
    (async () => {
      const previous = (await caches.keys()).filter((key) => key.startsWith(family));
      if (
        (
          await Promise.all(
            previous.map((key) => caches.match(local(start), { cacheName: key, ignoreVary: true })),
          )
        ).some(Boolean)
      )
        await prepare();
      await scope.skipWaiting();
    })(),
  );
});
scope.addEventListener("activate", (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      if (await ready())
        for (const key of await caches.keys())
          if (key !== cacheName && key.startsWith(family)) await caches.delete(key);
      await scope.clients.claim();
    })(),
  );
});
scope.addEventListener("message", (event: ExtendableMessageEvent) => {
  if (event.origin !== origin || event.data?.type !== "trippanel:prepare" || !event.ports[0]) return;
  const port = event.ports[0];
  event.waitUntil(
    prepare().then(
      () => port.postMessage({ ok: true }),
      () => port.postMessage({ ok: false }),
    ),
  );
});
scope.addEventListener("fetch", (event: FetchEvent) => {
  const r = event.request;
  if (r.method !== "GET" || r.headers.has("range")) return;
  const url = new URL(r.url);
  if (url.origin !== origin) return;
  const entry =
    r.mode === "navigate" &&
    url.pathname === "/" &&
    [...url.searchParams.keys()].every((k) => ["lang", "kc_theme", "viaje", "vista"].includes(k));
  if (entry) {
    event.respondWith(
      (async () => {
        const saved = await caches
          .match(local(start), { cacheName, ignoreVary: true })
          .catch(() => undefined);
        if (!saved) return fetch(r);
        if (!scope.navigator.onLine) return saved;
        const ctl = new AbortController(),
          timer = setTimeout(() => ctl.abort(), 6500);
        try {
          const response = await fetch(r, { signal: ctl.signal });
          return response.status >= 500 ? saved : response;
        } catch {
          return saved;
        } finally {
          clearTimeout(timer);
        }
      })(),
    );
  } else if (Object.hasOwn(assets, url.pathname)) {
    // Reuse only the listed, public bytes. No query strings become cache keys.
    event.respondWith(
      caches
        .match(local(url.pathname), { cacheName, ignoreVary: true })
        .catch(() => undefined)
        .then((response) => response || fetch(r)),
    );
  }
});
