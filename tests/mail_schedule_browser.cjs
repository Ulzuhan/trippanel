const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { chromium, webkit } = require("playwright");

async function run(base) {
  const sample = JSON.parse(await readFile(path.join(__dirname, "../fixtures/reprogramaciones-es-en.json"), "utf8")).en;
  const engine = process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true });
    page.setDefaultTimeout(8000);
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Cambios").click();
    const trip = new URL(page.url()).searchParams.get("viaje");
    const api = base + "/api/trips/" + trip;
    async function importNotice(body, expectedState, subject = sample.subject) {
      await page.getByRole("button", { name: /^(Importar correo EML|Abrir bandeja)$/ }).click();
      const mail = "From: reservas@operador.example\r\nSubject: " + subject +
        "\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n" + body;
      await dialog.getByLabel("Correo en formato EML").setInputFiles({
        name: "vuelo.eml", mimeType: "message/rfc822", buffer: Buffer.from(mail),
      });
      await button("Importar correo").click();
      await dialog.getByRole("heading", { name: subject }).waitFor();
      if (expectedState) await dialog.getByText(expectedState, { exact: true }).waitFor();
      if (body.includes("Pasajeros: 2")) {
        await dialog.locator("[data-mail-comparison]").getByText(/Viajeros asignados · 3.*correo · 2/).waitFor();
        await dialog.getByText("Revisa a quién cubre cada servicio. Se conservan ambas fuentes.").waitFor();
      }
      await button("Cerrar").click();
    }
    await importNotice(sample.body + "\n" + sample.offer);
    await page.getByText("Oferta de cambio recibida").waitFor();
    assert.equal(await button("Aprobar cambio").count(), 0);
    await importNotice("Reserva aún sin localizador\nNumber of guests: 2");
    await page.getByRole("heading", { name: "Correos privados por identificar" }).waitFor();
    assert.equal(await button("Cambios").locator(".count").innerText(), "1");
    assert.doesNotMatch(await page.locator("main").innerText(), /reservas@operador|Reserva aún sin localizador/);
    await page.getByRole("button", { name: /^Revisar correo 1/ }).click();
    await dialog.getByLabel("Reserva existente").selectOption("flight-a");
    await dialog.locator("[data-mail-comparison]").getByText(/Viajeros asignados · 3.*correo · 2/).waitFor();
    await dialog.locator("[data-mail-comparison]").getByText(/Viajeros · Alex/).waitFor();
    await button("Vincular a esta reserva").click();
    await dialog.getByText("Discrepancia", { exact: true }).waitFor();
    await button("Cerrar").click();
    await page.getByRole("heading", { name: "Discrepancias por contrastar" }).waitFor();
    const conflict = page.locator("article.change").filter({ hasText: "Horario por contrastar" });
    await conflict.locator("summary").click();
    await conflict.getByRole("button", { name: "Abrir mi correo original" }).click();
    await dialog.getByText(/Reserva aún sin localizador/).waitFor();
    await button("Cerrar").click();
    await button("Cerrar sin cambiar la reserva").click();
    await page.getByText(/Revisada por Alex/).waitFor();
    assert.equal(await button("Cambios").locator(".count").count(), 0);
    // El ferry llega a las 11:50. La conexión termina al cerrar el equipaje, no al despegar.
    const estimate = { arriving: "ferry-a", departing: "flight-a", minimum: 20, maximum: 35, source: "map", version: 0 };
    assert.ok((await page.request.post(api + "/connection-estimate", { data: estimate })).ok());
    const impacts = [
      ["11:40", "Llegarías 10 min después del cierre de equipaje"],
      ["11:50", "Sin margen para el traslado"],
      ["12:00", "El traslado requiere al menos 20 min"],
      ["12:15", "El traslado puede tardar hasta 35 min"],
      ["12:35", "Tras el traslado quedarían al menos 10 min"],
    ];
    for (const [bagDropCloses] of impacts) {
      const data = { booking: "flight-a", time: "13:00", reason: "Ensayo de conexión", bagDropCloses };
      assert.ok((await page.request.post(api + "/proposals", { data })).ok());
    }
    const declined = sample.body + "\nPrimera comunicación";
    await importNotice(declined);
    const change = page.locator("article.change.pending").filter({ hasText: "Reprogramación recibida" });
    assert.equal(await button("Cambios").locator(".count").innerText(), "6");
    await change.getByRole("button", { name: "Rechazar propuesta" }).click();
    await page.locator('dialog [data-action="decline"]').click();
    await page.getByText("Propuesta rechazada. Se conserva la reserva.", { exact: true }).waitFor();
    const history = page.locator("article.change").filter({ hasText: "Reprogramación recibida" });
    await history.getByText("Cerrada", { exact: true }).waitFor();
    await history.getByText(/Revisada por Alex/).waitFor();
    await importNotice(declined, "Cerrada");
    assert.equal(await history.count(), 1);
    assert.equal(await change.count(), 0);
    assert.equal(await button("Cambios").locator(".count").innerText(), "5");
    await importNotice(sample.body + "\nPasajeros: 2");
    for (const [cutoff, message] of impacts) {
      // La hora de recepción puede coincidir con el cierre de equipaje.
      const proposed = page.locator("article.change.pending").filter({
        has: page.locator(".diff").getByText(cutoff, { exact: true }),
      });
      assert.equal(await proposed.count(), 1, cutoff);
      await proposed.locator("summary").first().click();
      assert.ok((await proposed.locator(".impact").allInnerTexts()).some(text => text.includes(message)), message);
    }
    if (!(await change.locator(".diff").isVisible())) await change.locator("summary").first().click();
    const diff = (await change.locator(".diff").innerText()).replace(/\s+/g, " ");
    for (const expected of ["Fecha 2027-02-06 → 2027-02-07", "Fecha de llegada — → 2027-02-08",
                             "Salida 15:40 → 23:30", "Llegada — → 01:10", "Vuelo TPF204 → Q7202"]) {
      assert.ok(diff.includes(expected), diff);
    }
    const before = await (await page.request.get(api)).json();
    assert.equal(before.bookings.find(b => b.id === "flight-a").revision, 0);
    assert.deepEqual(before.notices, []);
    await change.getByRole("button", { name: "Aprobar cambio" }).click();
    await page.locator('dialog [data-action="approve"]').click();
    await page.getByText("Cambio confirmado.", { exact: true }).waitFor();
    const view = await (await page.request.get(api)).json();
    assert.equal(view.notices.length, 1);
    await button("Viaje").click();
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("Q7202");
    await dialog.getByRole("button", { name: "Ver reserva" }).click();
    await dialog.getByText(/8 feb 2027/).waitFor();
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await button("Cerrar").click();
    await button("Cambios").click();
    await importNotice("Traslado al hotel\nPasajeros: 3", null, "Recogida");
    await importNotice("Estancia confirmada\nNumber of guests: 2", null, "Alojamiento");
    await page.getByRole("button", { name: /^(Importar correo EML|Abrir bandeja)$/ }).click();
    await dialog.getByRole("button", { name: /^Ver correo · Alojamiento/ }).click();
    const comparison = dialog.locator("[data-private-counts]");
    await comparison.locator("summary").click();
    const other = comparison.getByLabel("Otro correo de este viaje");
    await other.waitFor();
    const pickup = await other.locator("option").filter({ hasText: /^Recogida/ }).getAttribute("value");
    // Una lectura tardía no debe volver a mostrar el recuento si se ha retirado la selección.
    const endpoint = api + "/mail/" + pickup;
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    await page.route(endpoint, async route => { await hold; await route.continue(); }, { times: 1 });
    const requested = page.waitForRequest(endpoint);
    await other.selectOption(pickup);
    await requested;
    await other.selectOption("");
    const received = page.waitForResponse(endpoint);
    release();
    await (await received).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await comparison.getByRole("status").innerText(), "");
    await other.selectOption(pickup);
    await comparison.getByText(/Revisa a quién cubre/).waitFor();
    assert.deepEqual(await comparison.locator(".tp-count strong").allTextContents(), ["2","3"]);
    assert.deepEqual(await comparison.locator(".tp-count span").allTextContents(), ["Alojamiento","Recogida"]);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await other.selectOption("");
    assert.equal(await comparison.getByRole("status").innerText(), "");
    await button("Volver a la bandeja").click();
    await dialog.getByRole("button", { name: /^Ver correo · Recogida/ }).click();
    await dialog.getByText(/Pasajeros: 3/).waitFor();
    assert.deepEqual((await (await page.request.get(api)).json()).bookings, view.bookings);
    console.log(engine.name() + " móvil · oferta intacta, rechazo sin reapertura y aprobación de otro horario.");
  } finally { await browser.close(); }
}
run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
