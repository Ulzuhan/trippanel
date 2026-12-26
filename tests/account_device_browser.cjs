// Run with TestAccountBrowser. The OpenID provider and all trips are local.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const engine = process.env.TRIPPANEL_ACCOUNT_BROWSER === "webkit" ? webkit : chromium;
const origin = process.argv[2];
const phrase = "SAMPLE LOCAL 13.4";
const button = (p, name) => p.getByRole("button", { name, exact: true });
async function counts(page) {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const q = indexedDB.open("trippanel-travel");
      q.onerror = () => reject(q.error);
      q.onsuccess = () => resolve(q.result);
    });
    const result = await Promise.all(
      ["profile", "packs", "files"].map(
        (name) =>
          new Promise((resolve, reject) => {
            const count = db.transaction(name).objectStore(name).count();
            count.onerror = () => reject(count.error);
            count.onsuccess = () => resolve(count.result);
          }),
      ),
    );
    db.close();
    return result;
  });
}
async function run(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  context.setDefaultTimeout(15000);
  const errors = [];
  context.on("request", (r) => {
    if (r.url().includes(encodeURIComponent(phrase)) || r.postData()?.includes(phrase))
      errors.push("passphrase left the device");
  });
  const login = async (p) => {
    await button(p, "Entrar con Account").click();
    // On subsequent logins the last trip opens with its account menu collapsed.
    await p.locator("[data-action=logout]").waitFor({ state: "attached" });
  };
  await page.goto(origin);
  await login(page);
  await button(page, "Abrir viaje de ejemplo").click();
  await page.waitForURL((url) => url.searchParams.has("viaje"));
  const trip = page.url();
  await page.locator("[data-action=offline]").first().click();
  await page.locator("[data-device-save]").click();
  await page.locator("[data-phrase]").fill(phrase);
  await page.locator("[data-repeat]").fill(phrase);
  await page.locator("[data-ticket]").first().check();
  await page.locator("[data-prepare]").click();
  await page.locator(".tp-open-local").waitFor({ timeout: 30000 });
  const link = await page.locator(".tp-open-local").getAttribute("href");
  assert.deepEqual(await counts(page), [1, 1, 1]);
  await page.keyboard.press("Escape");
  const viewer = await context.newPage();
  viewer.on("pageerror", (e) => errors.push(e.message));
  const open = async () => {
    await viewer.bringToFront();
    await viewer.goto(origin + link);
    await viewer.locator(".dv-gate input").fill(phrase);
    await viewer.locator("[data-unlock]").click();
    await viewer.locator(".dv-trip").waitFor();
  };
  await open();
  const ferry = viewer.locator(".dv-event").filter({ hasText: "Tagbilaran → Cebú" }).first();
  await ferry.locator(".quiet").click();
  await viewer.locator(".dv-form [name=time]").fill("09:55");
  await viewer.locator(".dv-form [name=reason]").fill("SAMPLE DRAFT");
  await viewer.locator(".dv-form .primary").click();
  await viewer.locator(".dv-draft").waitFor();
  // Expiry elsewhere locks access without erasing a copy or an unsent edit.
  assert.ok((await context.request.post(origin + "/api/auth/logout", { data: {} })).ok());
  await viewer.evaluate(() => window.dispatchEvent(new Event("online")));
  await viewer.waitForFunction(() => document.querySelector(".dv-gate")?.innerText.includes("misma cuenta"));
  assert.equal(await viewer.locator(".dv-gate input").count(), 0);
  assert.deepEqual(await counts(viewer), [1, 1, 1]);
  await page.bringToFront();
  await page.goto(origin);
  await login(page);
  await page.goto(trip);
  await page.locator(".tp-available").waitFor();
  await open();
  await viewer.locator("[data-view=drafts]").click();
  await viewer.locator(".dv-draft").filter({ hasText: "SAMPLE DRAFT" }).waitFor();
  await viewer.locator("[data-view=tickets]").click();
  await viewer.locator(".dv-ticket").first().click();
  await viewer.locator(".dv-ticket-stage:not([hidden]) canvas").waitFor();
  // Explicit sign-out in a separate tab invalidates all local media immediately.
  await page.locator("#trip-menu-trigger").click();
  await button(page, "Cerrar sesión").click();
  await page.locator("dialog [data-action=logout-discard]").waitFor();
  await button(page, "Volver").click();
  assert.deepEqual(await counts(page), [1, 1, 1]);
  if (!(await page.locator("[data-action=logout]").isVisible()))
    await page.locator("#trip-menu-trigger").click();
  await button(page, "Cerrar sesión").click();
  await page.locator("dialog [data-action=logout-discard]").click();
  await button(page, "Entrar con Account").waitFor();
  await viewer.bringToFront();
  await viewer.waitForFunction(() =>
    document.querySelector(".dv-gate")?.innerText.includes("Todavía no hay copias"),
  );
  assert.equal(await viewer.locator("canvas").count(), 0);
  assert.deepEqual(await counts(viewer), [0, 0, 0]);
  await context.setOffline(true);
  await viewer.goto(origin + "/");
  await viewer.waitForFunction(() =>
    document.querySelector(".dv-gate")?.innerText.includes("Todavía no hay copias"),
  );
  assert.equal(await viewer.locator("input").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    engine.name(),
    "· Account, sesión caducada, recuperación y cierre en otra pestaña con el PDF abierto.",
  );
}
(async () => {
  const browser = await engine.launch();
  try {
    await run(browser);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
