// This deferred script follows horizon.js. A network may disappear between
// the HTML and that bundle. Never retry the live entry or any authentication
// / invitation flow here. Fall back only to an installed public viewer.
export {};
async function recover() {
  const link = document.querySelector<HTMLAnchorElement>("[data-copy-launch]");
  if (!link || !navigator.serviceWorker?.controller || !("caches" in window)) return;
  const url = new URL(location.href);
  if (url.pathname !== "/" || (url.hash && url.hash !== "#update-copy")) return;
  if ([...url.searchParams.keys()].some((k) => !["lang", "kc_theme", "viaje", "vista"].includes(k))) return;
  const ready = await caches.match(link.href, { ignoreVary: true });
  if (!ready || !link.isConnected) return;
  const next = new URL(link.href);
  next.search = url.search;
  link.href = next.href;
  if (!document.documentElement.hasAttribute("data-trip-started")) location.replace(link.href);
}
void recover().catch(() => {
  /* The HTML still has a manual entry. */
});
