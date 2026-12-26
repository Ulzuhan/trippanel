// The selected trip survives a cold launch even when it isn't the latest
// save. Also exercise an update through a real, stale viewer link.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const base = process.argv[2];
const engine = process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium;

async function run(browser) {
  const page = await browser.newPage({
    viewport: { width: engine === webkit ? 320 : 1280, height: 822 },
    colorScheme: "light",
  });
  const context = page.context(),
    errors = [];
  page.setDefaultTimeout(13000);
  page.on("pageerror", (e) => errors.push(e.message));
  const call = async (path, data = {}) => {
    const response = await context.request.post(base + path, { data });
    if (!response.ok()) throw new Error(path + " · " + response.status());
    return response.json();
  };
  const get = async (id) =>
    (await context.request.get(base + "/api/trips/" + id, { failOnStatusCode: true })).json();
  await call("/api/session");
  const { id } = await call("/api/demo");
  const primary = await get(id);
  const second = await call("/api/trips", {
    title: "Viena en tren",
    name: "Alex",
    date: "2028-02-01",
    timezone: "Europe/Vienna",
  });
  const other = await get(second.id);
  const train = {
    kind: "train",
    travelers: [other.me],
    date: "2028-02-01",
    depart: "08:00",
    arrive: "09:00",
    trainNumber: "T51",
    from: "Brno",
    to: "Viena",
  };
  const bookings = "/api/trips/" + other.id + "/bookings";
  await call(bookings, train);
  const link = (id) => base + "/?viaje=" + id + "&vista=billetes&lang=es";
  const click = (s) => page.locator(s).first().click();
  const pass = "PRIVATE LIBRARY QA 134";
  const unlock = async (title) => {
    await page.locator(".dv-gate input").fill(pass);
    await click("[data-unlock]");
    await page.locator(".dv-trip").waitFor();
    assert.equal(await page.locator("h1").innerText(), title);
  };
  for (const trip of [primary, other]) {
    await page.goto(link(trip.id));
    await click("[data-action=offline]");
    await click("[data-device-save]");
    await page.locator("[data-phrase]").fill(pass);
    if (trip === primary) {
      await page.locator("[data-repeat]").fill(pass);
      await page.locator("[data-ticket]").first().check();
    } else assert.equal(await page.locator("[data-repeat]").count(), 0);
    await click("[data-prepare]");
    await page.locator(".tp-open-local").waitFor({ timeout: 30000 });
  }
  await page.goto(link(id));
  const target = page.locator(".tp-available");
  const url = new URL(await target.getAttribute("href"), base);
  assert.equal(url.pathname, "/device.html");
  assert.equal(url.hash, "#tickets/" + primary.offlineCopy.owner);
  assert.ok(!url.search.includes(primary.offlineCopy.owner) && !url.href.includes(primary.title));
  await target.click();
  await unlock(primary.title);
  await page.locator(".dv-ticket").first().waitFor();
  await click(".dv-ticket");
  await page.locator(".dv-ticket-stage:not([hidden]) canvas").waitFor();
  await click(".dv-ticket-text summary");
  await page.waitForFunction(() => {
    const p = document.querySelector(".dv-ticket-text p");
    return p && p.innerText.length > 3 && !p.innerText.startsWith("Abriendo");
  });
  await page.keyboard.press("Escape");
  await page.locator(".dv-sheet").waitFor({ state: "hidden" });
  assert.ok(await page.locator(".dv-ticket").evaluate((el) => document.activeElement === el));
  await context.setOffline(true);
  await page.goto(link(id));
  await unlock(primary.title);
  await page.locator(".dv-title select").selectOption(other.offlineCopy.owner);
  await page.getByRole("heading", { level: 1, name: other.title }).waitFor();
  await click(".dv-head .round");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await context.setOffline(false);
  await call(bookings, { ...train, date: "2028-02-02", from: "Viena", to: "Graz", trainNumber: "T52" });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await click(".dv-status a");
  await page.locator("[data-device-save]").waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  await click("[data-device-save]");
  await page.locator("[data-phrase]").fill(pass);
  await click("[data-prepare]");
  await page.waitForFunction(() =>
    document.querySelector("[data-prepare]")?.textContent.includes("Actualizar"),
  );
  await click("[data-prepare]");
  await click(".tp-open-local");
  await unlock(other.title);
  await page.locator(".dv-event").filter({ hasText: "Graz" }).waitFor();
  assert.equal(await page.locator(".dv-title option").count(), 2);

  // No data is left in the document as soon as a tab is hidden.
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
  await page.locator(".dv-gate").waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /Graz|Viena|Filipinas/);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await page.locator(".dv-gate input").waitFor();
  await click(".dv-gate summary");
  await click(".dv-gate details button");
  await click(".dv-gate .dv-actions .danger");
  await page.waitForFunction(() => document.body.innerText.includes("Todavía no hay copias"));
  assert.equal((await get(other.id)).bookings.length, 2);
  assert.equal((await get(id)).bookings.length, primary.bookings.length);
  assert.deepEqual(errors, []);
  console.log(
    engine.name(),
    "· dos viajes, acceso directo, foco, regreso, actualización y eliminación local.",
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
