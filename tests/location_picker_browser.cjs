// Real temporary trips, without any external geocoder or tile service.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
async function check(base) {
  const engine = process.env.TRIPPANEL_ROUTE_BROWSER === "webkit" ? webkit : chromium;
  const mobile = engine === webkit;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: mobile ? 390 : 1280, height: 844 },
      isMobile: mobile,
      hasTouch: mobile,
    });
    page.setDefaultTimeout(8100);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== base) errors.push(r.url());
    });
    const post = async (path, data = {}) => {
      const response = await page.request.post(base + path, { data });
      assert.ok(response.ok(), await response.text());
      return response.json();
    };
    await post("/api/session");
    const trip = await post("/api/trips", {
      title: "Conexiones",
      name: "Alex",
      date: "2028-03-02",
      timezone: "Europe/Madrid",
    });
    const api = "/api/trips/" + trip.id;
    const state = async () => (await page.request.get(base + api)).json();
    const { me } = await state();
    const booking = await post(api + "/bookings", {
      kind: "ferry",
      travelers: [me],
      date: "2028-03-02",
      depart: "08:00",
      arrive: "09:00",
      from: "Puerto de Barcelona",
      to: "Muelle de pruebas",
    });
    const point = async (slot) => (await state()).places[booking.id][slot];
    assert.equal((await point("from")).category, "port");
    assert.equal(await point("to"), undefined);
    const go = async () => {
      await page.goto(base + "/?viaje=" + trip.id + "&vista=viaje&lang=es");
      await page.locator(".plan .row").first().waitFor();
      if (mobile) await page.locator('[data-action="toggle-map"]').first().click();
    };
    const dialog = page.getByRole("dialog");
    const button = (name) => page.getByRole("button", { name, exact: true });
    const save = async () => {
      await button("Guardar ubicación").click();
      await dialog.waitFor({ state: "hidden" });
    };
    const atlas = page.locator("#trip-map[data-status=ready]");
    const lat = dialog.locator("[name=lat]");
    const lookup = dialog.locator(".point-editor [role=combobox]");
    await go();
    await page.locator(".suggestion-note").waitFor();
    await atlas.click({ position: { x: 62, y: 82 } });
    assert.equal(await dialog.locator("select[name=key]").inputValue(), booking.id + "/to");
    assert.equal(await lat.isVisible(), false);
    assert.notEqual(await lat.inputValue(), "");
    await lookup.fill("Puerto de Barcelona");
    await dialog.getByRole("option").filter({ hasText: "Puerto · España" }).waitFor();
    await lookup.fill("Aeropuerto de Madrid");
    await dialog.getByRole("option").filter({ hasText: "Barajas" }).waitFor();
    await lookup.fill("MAD");
    await dialog.getByRole("option").filter({ hasText: "Barajas" }).waitFor();
    await lookup.press("ArrowDown");
    await lookup.press("Enter");
    assert.ok(Math.abs(+(await lat.inputValue()) - 40.49) < 0.05);
    await dialog.locator(".pick-map").click({ position: { x: 85, y: 109 } });
    const clicked = Number(await lat.inputValue());
    if (!mobile) {
      const pin = await dialog.locator(".chosen-pin").boundingBox();
      const x = pin.x + 14,
        y = pin.y + 14;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 20, y + 23, { steps: 8 });
      await page.mouse.up();
      await page.waitForFunction(
        (before) => Number(document.querySelector("dialog [name=lat]").value) !== before,
        clicked
      );
    }
    const chosen = Number(await lat.inputValue());
    assert.ok(Math.abs(chosen - 40.49) > 0.003);
    await save();
    assert.equal((await point("to")).lat, chosen);
    await go();
    await atlas.waitFor();
    await page.locator(".map-index summary").click();
    const stop = page.locator('[data-stop-key="' + booking.id + '/from"]');
    await stop.locator('[data-action="edit-place"]').click();
    await button("Quitar punto").click();
    await save();
    await go();
    await atlas.waitFor();
    assert.equal((await point("from")).lat, null);
    assert.equal(await page.locator(".map-pin").count(), 1);
    await page.locator(".map-edit").click();
    await dialog.locator(".coords summary").click();
    await lat.fill("0");
    await dialog.locator("[name=lon]").fill("-3.75");
    await save();
    assert.equal((await point("to")).lat, 0);
    assert.equal((await point("to")).lon, -3.75);
    await button("Ideas").click();
    if (mobile && !(await page.locator(".map-panel").isVisible())) await button("Mostrar mapa").click();
    await button("Crear idea en el mapa").click();
    await lookup.fill("Madrid");
    const madrid = dialog.getByRole("option").filter({ hasText: "Ciudad · España" }).first();
    if (mobile) await madrid.tap();
    else await madrid.click();
    await button("Guardar idea").click();
    await dialog.waitFor({ state: "hidden" });
    const idea = (await state()).ideas[0];
    assert.equal(idea.name, "Madrid");
    assert.ok(Math.abs(idea.lat - 40.42) < 0.05);
    await button("Añadir reserva").first().click();
    const origin = dialog.locator("input[name=from]");
    await origin.fill("Madrid");
    const mad = dialog.getByRole("option").filter({ hasText: "Barajas" }).first();
    if (mobile) await mad.tap();
    else await mad.click();
    assert.equal(await origin.inputValue(), "MAD");
    await dialog.locator("input[name=to]").fill("MNL");
    await dialog.getByRole("option").filter({ hasText: "MNL" }).waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await dialog.isVisible());
    await button("Pegar texto o enlace").click();
    await button("Volver al alta manual").click();
    assert.equal(await origin.inputValue(), "MAD");
    assert.deepEqual(errors, []);
    console.log(
      engine.name() + " · puerto automático, toque, búsqueda y edición de puntos, ideas, reserva y vuelta al borrador."
    );
  } finally {
    await browser.close();
  }
}
check(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
