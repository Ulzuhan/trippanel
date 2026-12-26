// A deliberate opt-in to street tiles must not outlive a disconnect.
// The local reference map remains usable without fetching from a provider.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const base = process.argv[2];
const engine = process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium;

async function run(browser) {
  const mobile = engine === webkit;
  const page = await browser.newPage({
    viewport: { width: mobile ? 360 : 1240, height: 820 },
    hasTouch: mobile,
    isMobile: mobile,
  });
  const context = page.context(),
    errors = [];
  page.setDefaultTimeout(10000);
  page.on("pageerror", (error) => errors.push(error.message));
  let tiles = 0;
  await context.route("https://**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== "https://tiles.example.test" || url.search) errors.push(url.origin);
    tiles++;
    return route.fulfill({
      contentType: "image/png",
      headers: { "access-control-allow-origin": "*" },
      body: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+6jAAAAAASUVORK5CYII=",
        "base64",
      ),
    });
  });
  const post = async (path, data = {}) =>
    (await context.request.post(base + path, { data, failOnStatusCode: true })).json();
  await post("/api/session");
  const { id } = await post("/api/trips", {
    title: "Dos aeropuertos",
    name: "Alex",
    date: "2028-03-02",
    timezone: "Asia/Tokyo",
  });
  const trip = "/api/trips/" + id;
  const state = async () => (await context.request.get(base + trip, { failOnStatusCode: true })).json();
  const { me } = await state();
  const flight = await post(trip + "/bookings", {
    kind: "flight",
    date: "2028-03-02",
    travelers: [me],
    from: "HKG",
    to: "Osaka",
    flightNumber: "XL872",
    departureTimezone: "Asia/Hong_Kong",
    arrivalTimezone: "Asia/Tokyo",
    depart: "20:15",
    arrive: "23:55",
    provider: "East Pacific",
  });
  const current = async () => (await state()).places?.[flight.id]?.to;
  assert.equal(await current(), undefined);
  const panel = page.locator(".map-panel");
  const dialog = page.getByRole("dialog");
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const atlas = panel.locator("#trip-map[data-status=ready]");
  const streets = button(panel, "Mostrar calles");
  const change = async () => {
    const edit = panel.locator('details [data-action=edit-place][data-id="' + flight.id + '/to"]');
    const section = panel
      .locator("details")
      .filter({ has: page.locator('[data-action=edit-place][data-id="' + flight.id + '/to"]') });
    if (!(await section.evaluate((el) => el.open))) await section.locator("summary").click();
    await edit.click();
    await dialog.locator(".pick-map").waitFor();
  };
  await page.goto(base + "/?viaje=" + id + "&vista=viaje&lang=es");
  await page.locator(".plan .row").first().waitFor();
  if (mobile) await page.locator('[data-action="toggle-map"]').first().click();
  await atlas.waitFor();
  assert.equal(tiles, 0);
  await streets.click();
  await panel.locator(".leaflet-tile-loaded").first().waitFor();
  await context.setOffline(true);
  await atlas.waitFor();
  assert.equal(await streets.count(), 0);
  await context.setOffline(false);
  await streets.waitFor();
  assert.equal(await panel.locator(".street-pin").count(), 0);

  await change();
  const choices = dialog.locator(".tp-place-choices button");
  await choices.first().waitFor();
  assert.deepEqual((await choices.locator("strong").allTextContents()).sort(), ["ITM", "KIX"]);
  assert.equal(await dialog.locator(".chosen-pin").count(), 0);
  const lat = dialog.locator("[name=lat]"),
    lon = dialog.locator("[name=lon]");
  assert.equal(await lat.inputValue(), "");
  await choices.filter({ hasText: "KIX" }).click();
  const target = [await lat.inputValue(), await lon.inputValue()];
  assert.equal(+target[0], 34.427299);
  await button(dialog, "Mostrar calles").click();
  await dialog.locator(".leaflet-tile-loaded").first().waitFor();
  await context.setOffline(true);
  await dialog.getByText("Sin conexión. Se muestra el mapa de referencia.").waitFor();
  await dialog.locator(".chosen-pin").waitFor();
  assert.deepEqual([await lat.inputValue(), await lon.inputValue()], target);
  await context.setOffline(false);
  await button(dialog, "Mostrar calles").waitFor();
  assert.deepEqual([await lat.inputValue(), await lon.inputValue()], target);

  // A different client saves a manual change while the picker is open.
  const path = trip + "/bookings/" + flight.id + "/place";
  const other = await browser.newContext({ storageState: await context.storageState() });
  const edit = async (lat, lon, version) =>
    other.request.post(base + path, { data: { slot: "to", lat, lon, version }, failOnStatusCode: true });
  await edit(34.77, 135.42, 0);
  await button(dialog, "Guardar ubicación").click();
  const decision = dialog.locator("[name=decision]");
  await decision.first().waitFor();
  assert.equal(await dialog.locator("[name=decision]:checked").count(), 0);
  assert.equal((await current()).lat, 34.77);
  await dialog.locator("[value=mine]").check();
  await edit(34.78, 135.44, 1);
  await button(dialog, "Confirmar ubicación").click();
  await dialog.getByText(/34\.780000/).waitFor();
  assert.equal(await dialog.locator("[name=decision]:checked").count(), 0);
  await dialog.locator("[value=trip]").check();
  await button(dialog, "Confirmar ubicación").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await current()).lat, 34.78);
  await change();
  await dialog.locator(".pick-map").click({ position: { x: 85, y: 111 } });
  const chosen = Number(await lat.inputValue());
  assert.notEqual(chosen, 34.78);
  await edit(34.75, 135.41, 2);
  await button(dialog, "Guardar ubicación").click();
  await dialog.locator("[value=mine]").check();
  await button(dialog, "Confirmar ubicación").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await current()).lat, chosen);
  assert.deepEqual(errors, []);
  console.log(engine.name(), "· Osaka, reconexión sin calles y dos cambios simultáneos de ubicación.");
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
