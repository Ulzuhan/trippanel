const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { join } = require("node:path");
const { chromium, webkit } = require("playwright");

async function run(base, directory) {
  const engine = process.env.TRIPPANEL_WALLET_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true });
    const page = await context.newPage();
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    const trip = base + "/api/trips/" + new URL(page.url()).searchParams.get("viaje");
    await button("Añadir reserva").click();
    await dialog.getByLabel("Origen", { exact: true }).fill("Cebú");
    await dialog.getByLabel("Destino", { exact: true }).fill("Manila");
    await dialog.getByLabel("Hora de salida", { exact: true }).fill("23:40");
    await dialog.getByLabel("Localizador privado", { exact: true }).fill("PRIVADO-PASE");
    await dialog.getByRole("checkbox", { name: "Alex" }).check();
    await button("Guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("PRIVADO-PASE");
    await dialog.getByRole("button", { name: "Ver reserva" }).click();
    await button("Mi cartera").click();
    const pass = join(directory, "ejemplo.pkpass");
    await dialog.getByLabel("Archivo .pkpass").setInputFiles(pass);
    await button("Guardar pase de Apple").click();
    const external = [];
    page.on("request", req => {
      if (new URL(req.url()).origin !== new URL(base).origin) external.push(req.url());
    });
    await button("Consultar datos de embarque").click();
    await dialog.getByRole("heading", { name: "Datos de mi pase" }).waitFor();
    for (const value of ["5J572", "F12", "Delayed", "+45 min"]) {
      await dialog.getByText(value, { exact: true }).waitFor();
    }
    await dialog.getByText("La referencia de la reserva y la hora de salida coinciden con tu pase.").waitFor();
    await dialog.locator(".flight-status summary").click();
    assert.equal(await dialog.locator("[data-public-flight]").count(), 0);
    await dialog.getByLabel("Fecha de salida en el aeropuerto de origen").fill("2027-02-06");
    const tracker = dialog.getByRole("link", { name: "Ver estado de esa fecha en FlightStats" });
    const trackerUrl = "https://www.flightstats.com/v2/flight-tracker/5J/572?year=2027&month=2&date=6";
    assert.equal(await tracker.getAttribute("href"), trackerUrl);
    assert.equal(await tracker.getAttribute("rel"), "noopener noreferrer");
    const current = (await (await page.request.get(trip)).json()).bookings.find(b => b.private?.locator === "PRIVADO-PASE");
    assert.ok(!current.trackingNumber && !current.flightNumber);
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    assert.deepEqual(external, []);
    const outbound = [];
    await context.route("https://**/*", async route => {
      const req = route.request();
      outbound.push([req.url(), req.method(), (await req.allHeaders()).referer, req.postData()]);
      await route.fulfill({ contentType: "text/plain", body: "Consulta pública de prueba" });
    });
    const [lookup] = await Promise.all([context.waitForEvent("page"), tracker.click()]);
    await lookup.waitForLoadState();
    assert.deepEqual(outbound, [[trackerUrl, "GET", undefined, null]]);
    await lookup.close();
    await context.unroute("https://**/*");
    await button("Volver a mi cartera").click();
    const [download] = await Promise.all([
      page.waitForEvent("download"), dialog.getByRole("link", { name: "Abrir pase .pkpass" }).click(),
    ]);
    assert.equal(download.suggestedFilename(), "pase.pkpass");
    assert.deepEqual(await readFile(await download.path()), await readFile(pass));
    const google = "https://pay.google.com/gp/v/save/dW5v.ZG9z.dHJlcw";
    const visits = [];
    await page.route("https://pay.google.com/**", async route => {
      visits.push(route.request().url());
      await route.fulfill({ contentType: "text/plain", body: "Google Wallet de prueba" });
    });
    await dialog.getByLabel("Enlace del operador").fill(google);
    await button("Guardar enlace de Google").click();
    await button("Abrir en Google Wallet").waitFor();
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    assert.equal(await page.locator("body").evaluate(el => el.innerHTML.includes("dHJlcw")), false);
    await button("Quitar pase de Apple").click();
    await button("Volver a mi cartera").click();
    await dialog.getByRole("link", { name: "Abrir pase .pkpass" }).waitFor();
    await button("Quitar pase de Apple").click();
    await button("Confirmar retirada").click();
    await button("Guardar pase de Apple").waitFor();
    assert.equal(await button("Consultar datos de embarque").count(), 0);
    assert.deepEqual(visits, []);
    await button("Abrir en Google Wallet").click();
    await page.waitForURL(google);
    assert.deepEqual(visits, [google]);
    console.log("Cartera móvil · pase de una reserva con localizador, consulta por número comercial y retirada del pase.");
  } finally { await browser.close(); }
}
run(process.argv[2], process.argv[3]).catch(error => { console.error(error); process.exitCode = 1; });
