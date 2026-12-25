const assert = require("node:assert/strict");
const { writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

async function check(base, directory) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 360, height: 800 }, isMobile: true });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    const page = await context.newPage();
    const button = name => page.getByRole("button", { name, exact: true });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    const root = base + "/api/trips/" + new URL(page.url()).searchParams.get("viaje");
    const first = { kind: "flight", date: "2027-02-06", from: "Cebú", to: "Manila", depart: "23:40",
      arrive: "01:00", arriveDate: "2027-02-07", travelers: ["alex"], flightNumber: "5j 584", locator: "FICT-LOCAL" };
    const saved = await page.request.post(root + "/bookings", { data: { ...first, commonLocator: "FICT-GROUP",
      additionalLegs: [{ kind: "flight", date: "2027-02-08", from: "Manila", to: "Cebú", depart: "08:00",
        travelers: ["alex"], flightNumber: "PR-1844" }] } });
    assert.ok(saved.ok(), await saved.text());
    const dialog = page.getByRole("dialog");
    await button("Añadir reserva").click();
    await dialog.getByLabel("Origen", { exact: true }).fill("Manila");
    await dialog.getByLabel("Destino", { exact: true }).fill("Cebú");
    await dialog.getByLabel("Hora de salida", { exact: true }).fill("12:10");
    await dialog.getByLabel("Localizador privado", { exact: true }).fill("AB1234");
    await dialog.getByRole("checkbox", { name: "Alex" }).check();
    await button("Guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    await page.reload();
    await button("Viaje").click();
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("FICT-GROUP");
    await dialog.getByRole("listitem").filter({ hasText: "Tramo 1 de 2" }).getByRole("button", { name: "Ver reserva" }).click();
    const requests = [];
    await context.route("https://**/*", async route => {
      const req = route.request();
      requests.push([req.url(), req.method(), (await req.allHeaders()).referer, req.postData()]);
      await route.fulfill({ contentType: "text/plain", body: "Consulta externa del vuelo" });
    });
    const panel = dialog.locator(".flight-status");
    await panel.locator("summary").click();
    const dated = panel.getByRole("link", { name: /esa fecha en FlightStats/ });
    const expected = "https://www.flightstats.com/v2/flight-tracker/5J/584?year=2027&month=2&date=6";
    assert.equal(await dated.getAttribute("href"), expected);
    await panel.getByText(/La fecha sugerida es la del viaje/).waitFor();
    const day = panel.getByLabel("Fecha de salida en el aeropuerto de origen");
    await day.fill("");
    assert.equal(await dated.count(), 0);
    assert.equal(await panel.getByRole("button", { name: /Copiar enlace/ }).count(), 0);
    await day.fill("2027-02-05");
    const adjusted = expected.replace("date=6", "date=5");
    assert.equal(await dated.getAttribute("href"), adjusted);
    assert.equal(await panel.getByRole("link", { name: /Flightradar24/ }).getAttribute("href"), "https://www.flightradar24.com/data/flights/5j584");
    await panel.getByRole("button", { name: /Copiar enlace/ }).click();
    await panel.getByText(/Enlace público copiado/).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), adjusted);
    assert.deepEqual(requests, []);
    const [external] = await Promise.all([context.waitForEvent("page"), dated.click()]);
    await external.waitForLoadState();
    assert.deepEqual(requests, [[adjusted, "GET", undefined, null]]);
    await external.close();
    const alerts = dialog.locator(".flight-alerts");
    await alerts.locator("summary").click();
    const providers = ["https://www.google.com/travel/flights", "https://www.expertflyer.com/free-program"];
    for (const [i, url] of providers.entries()) {
      const link = alerts.getByRole("link").nth(i);
      assert.equal(await link.getAttribute("href"), url);
      const [provider] = await Promise.all([context.waitForEvent("page"), link.click()]);
      await provider.waitForLoadState();
      await provider.close();
      assert.deepEqual(requests.at(-1), [url, "GET", undefined, null]);
    }
    assert.equal(requests.length, 3);
    await dialog.getByRole("button", { name: /Tramo 2 de 2/ }).click();
    await panel.locator("summary").click();
    assert.match(await dated.getAttribute("href"), /\/PR\/1844\?year=2027&month=2&date=8$/);
    await button("Cerrar").click();
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("AB1234");
    await dialog.getByRole("button", { name: "Ver reserva" }).click();
    await panel.locator("summary").click();
    assert.deepEqual(await panel.getByRole("link").evaluateAll(nodes => nodes.map(n => n.href)), ["https://www.skyscanner.es/seguimiento-de-vuelos"]);

    const response = await page.request.get(root + "/offline");
    assert.ok(response.ok());
    const filename = join(directory, "enlaces-vuelo.html");
    await writeFile(filename, await response.body());
    const offline = await browser.newContext({ offline: true });
    const file = await offline.newPage();
    const surprises = [];
    file.on("request", req => { if (/^https?:/.test(req.url())) surprises.push(req.url()); });
    await file.goto(pathToFileURL(filename).href);
    assert.equal(await file.locator("[data-public-flight]").count(), 2);
    assert.equal(await file.getByRole("button", { name: "Guardar un correo de alerta", includeHidden: true }).count(), 0);
    assert.equal(await file.locator("[data-public-flight]").first().getAttribute("href"), expected);
    const offlineFlight = file.locator(".flight-status").first();
    await offlineFlight.locator("summary").click();
    await offlineFlight.getByLabel("Fecha de salida en el aeropuerto de origen").fill("2027-02-05");
    assert.equal(await offlineFlight.locator("[data-public-flight]").getAttribute("href"), adjusted);
    assert.deepEqual(surprises, []);
    const token = (await (await page.request.post(root + "/invite", { data: { member: "noa" } })).json()).token;
    const reader = await browser.newContext();
    await reader.request.post(base + "/api/session", { data: {} });
    await reader.request.post(base + "/api/join", { data: { token } });
    const view = await (await reader.request.get(root)).json();
    assert.ok(view.bookings.every(b => !b.trackingNumber));
    const share = (await (await page.request.post(root + "/share", { data: {} })).json()).share;
    assert.ok(!(await (await page.request.get(base + "/s/" + share)).text()).includes("data-flight-status"));
    await alerts.locator("summary").click();
    await button("Guardar un correo de alerta").click();
    const eml = "From: alertas@example.test\r\nSubject: Precio para Cebu\r\n\r\nFICT-GROUP · 89 EUR";
    await dialog.getByLabel(/Correo en formato EML/).setInputFiles({
      name: "precio.eml", mimeType: "message/rfc822", buffer: Buffer.from(eml),
    });
    await dialog.getByLabel("Guardar como").selectOption({ label: "Alerta personal de precio" });
    await button("Importar correo").click();
    await dialog.getByText("Alerta personal de precio", { exact: true }).waitFor();
    await dialog.locator("pre").filter({ hasText: "89 EUR" }).waitFor();
    assert.equal(await button("Vincular a esta reserva").count(), 0);
    await button("Descartar correo").click();
    await dialog.getByText(/Descartado/).waitFor();
    await button("Cerrar").click();
    await button("Viaje").click();
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("AB1234");
    await dialog.getByRole("button", { name: "Ver reserva" }).click();
    await button("Corregir o cancelar").click();
    await dialog.getByLabel("Número de vuelo comercial").fill("PR2680");
    await dialog.getByLabel("Motivo o fuente").fill("Número de la confirmación");
    await button("Guardar propuesta").click();
    const change = page.locator("article.change").filter({ hasText: "PR2680" });
    await change.getByRole("button", { name: "Aprobar cambio" }).click();
    await page.locator('dialog [data-action="approve"]').click();
    await change.getByText("Confirmado", { exact: true }).waitFor();
    await button("Viaje").click();
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("AB1234");
    await dialog.getByRole("button", { name: "Ver reserva" }).click();
    await panel.locator("summary").click();
    assert.match(await dated.getAttribute("href"), /\/PR\/2680\?/);
    console.log("Estado por tramo y fecha, enlaces externos sin localizador y correo de precio guardado y descartado en la bandeja personal.");
  } finally { await browser.close(); }
}
check(process.argv[2], process.argv[3]).catch(e => { console.error(e); process.exitCode = 1; });
