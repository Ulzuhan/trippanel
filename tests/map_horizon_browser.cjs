// Viaje ficticio de varias zonas con una ruta en el Pacífico y una parada sin coordenadas.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");

async function check(base) {
  const engine = process.env.TRIPPANEL_ROUTE_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 850 }, colorScheme: "dark" });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => {
      if (/^https?:/.test(req.url()) && new URL(req.url()).origin !== base) errors.push(req.url());
    });
    const button = name => page.getByRole("button", { name, exact: true });
    async function post(path, data) {
      const response = await page.request.post(base + path, { data });
      assert.ok(response.ok(), await response.text());
      return response.json();
    }
    await post("/api/session", {});
    const trip = await post("/api/trips", {
      title: "Euskadi y Pacífico", date: "2028-01-03", timezone: "Pacific/Fiji", name: "Ane",
    });
    const api = "/api/trips/" + trip.id;
    const { me } = await (await page.request.get(base + api)).json();
    const ferry = await post(api + "/bookings", {
      kind: "ferry", travelers: [me], date: "2028-01-03", depart: "08:00", arrive: "09:00",
      from: "Este", to: "Oeste", note: "NOTA DE PRUEBA",
    });
    for (const [slot, lon] of [["from", 179.8], ["to", -179.9]]) {
      await post(api + "/bookings/" + ferry.id + "/place", { version: 0, slot, lat: 0, lon });
    }
    await post(api + "/bookings", {
      kind: "train", travelers: [me], date: "2028-01-07", depart: "18:00", arrive: "19:30",
      from: "Bilbao · vía 2", to: "Donostia · vía 1", trainNumber: "TP123",
    });
    await post(api + "/ideas/museo-de-prueba-bilbao", {
      name: "Museo", lat: 43.268, lon: -2.934, day: "2028-01-07", version: 0, shared: false,
    });
    // La ausencia del fondo cartográfico nunca debe bloquear la agenda.
    await page.route("**/land.json", route => route.abort(), { times: 1 });
    await page.goto(base + "/?viaje=" + trip.id + "&vista=viaje");
    const map = page.locator(".map-panel");
    await map.locator("#trip-map[data-status=ready]").waitFor();
    assert.match(await map.locator("#map-status").innerText(), /no disponible/);
    assert.doesNotMatch(await map.innerText(), /NOTA DE PRUEBA/);
    const pins = map.locator(".map-pin");
    assert.equal(await pins.count(), 2);
    const boxes = await pins.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().x));
    assert.ok(Math.abs(boxes[1] - boxes[0]) > 120);
    await map.locator(".map-caption").last().click();
    assert.equal(await pins.last().getAttribute("aria-pressed"), "true");
    await pins.first().press("Enter");
    assert.equal(await pins.first().getAttribute("aria-pressed"), "true");
    await pins.last().press("Enter");
    await map.locator(".map-preview").getByText(/2\. Oeste/).waitFor();
    await button("Ir a la agenda").press("Enter");
    const details = page.locator(".plan .row.on-map [data-action=detail]");
    assert.ok(await details.evaluate(el => el === document.activeElement));
    assert.equal(await page.locator(".plan .row.on-map .map-shortcut").innerText(), "2");
    await details.press("Enter");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await button("Ver todos los puntos").press("Enter");
    await map.locator("#map-status").getByText(/Natural Earth/).waitFor();
    await map.locator("#map-index-label").press("Enter");
    await map.locator(".map-index button[data-action=focus-stop]").last().press("Enter");
    await map.locator(".map-preview").getByText(/2\. Oeste/).waitFor();
    assert.ok(await map.locator("h2").evaluate(el => el === document.activeElement));
    await page.locator('[data-plan-date="2028-01-07"]').press("Enter");
    await map.locator(".empty").waitFor();
    assert.equal(await pins.count(), 0);
    assert.equal(await page.locator("#plan-day").inputValue(), "2028-01-07");
    await button("Ideas").click();
    await map.locator("#trip-map[data-status=ready]").waitFor();
    assert.match(await map.locator(".map-preview").innerText(), /Museo/);
    assert.doesNotMatch(await map.innerText(), /Oeste/);
    await page.setViewportSize({ width: 320, height: 740 });
    await button("Mostrar mapa").waitFor();
    assert.ok((await page.locator("#plan-day").boundingBox()).height >= 44);
    await page.locator(".change .map-shortcut").press("Enter");
    await map.locator("#trip-map[data-status=ready]").waitFor();
    await button("Ir a la agenda").press("Enter");
    assert.ok(await page.locator(".change .map-shortcut").evaluate(el => el === document.activeElement));
    assert.equal(await page.locator("#plan-day").inputValue(), "2028-01-07");
    await button("Mostrar mapa").waitFor();
    assert.equal(await map.count(), 0);
    await button("Confirmado").click();
    await page.locator("#plan-day").selectOption("2028-01-03");
    await page.locator(".plan .map-shortcut").press("Enter");
    await map.locator("#trip-map[data-status=ready]").waitFor();
    await button("Ver todos los puntos").click();
    await pins.last().waitFor();
    assert.equal(await pins.count(), 2);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    const stay = await post(api + "/bookings", {
      kind: "stay", travelers: [me], location: "Donostia", date: "2028-01-07", checkOutDate: "2028-01-10",
      checkIn: "20:00",
    });
    await post(api + "/bookings/" + stay.id + "/place", { version: 0, slot: "location", lat: 43.32, lon: -1.98 });
    await page.goto(base + "/?lang=en&viaje=" + trip.id + "&vista=viaje");
    await page.locator("#plan-day").selectOption("2028-01-08");
    await page.locator(".plan .map-shortcut").press("Enter");
    await map.locator("#trip-map[data-status=ready]").waitFor();
    assert.doesNotMatch(await map.locator(".map-preview").innerText(), /20:00/);
    await button("Go to itinerary").press("Enter");
    assert.match(await page.locator(".plan .row.on-map").innerText(), /Donostia/);
    assert.deepEqual(errors, []);
    console.log(engine.name() + " · mapa y agenda sincronizados con teclado, sin red externa, con cambio de día y ancho.");
  } finally {
    await browser.close();
  }
}
check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
