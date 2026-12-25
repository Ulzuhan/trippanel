const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium, webkit } = require("playwright");

async function run(base, directory) {
  const engine = process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const mobile = { viewport: { width: 360, height: 800 }, isMobile: true };
    const page = await browser.newPage(mobile);
    const dialog = page.getByRole("dialog");
    const button = name => page.getByRole("button", { name, exact: true });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    await button("Guardar copia").click();
    await dialog.getByText("Opciones de la copia y otros formatos", { exact: true }).click();
    await dialog.getByLabel("Preparar cambios de horario en la copia HTML").check();
    const downloading = page.waitForEvent("download");
    await button("Descargar copia HTML").click();
    const copy = path.join(directory, "horarios.html");
    await (await downloading).saveAs(copy);
    await button("Cerrar").click();
    const offline = await browser.newContext({ ...mobile, offline: true });
    const file = await offline.newPage();
    const errors = [];
    file.on("pageerror", err => errors.push(err.message));
    file.on("request", r => { if (/^https?:/.test(r.url())) errors.push(r.url()); });
    await file.goto(pathToFileURL(copy).href);
    const ferry = file.locator("li").filter({ hasText: "Tagbilaran → Cebú" }).first();
    await ferry.getByRole("button", { name: "Preparar cambio de horario" }).click();
    await ferry.getByLabel("Hora de salida", { exact: true }).fill("09:20");
    await ferry.getByLabel("Hora de llegada", { exact: true }).fill("08:10");
    await ferry.getByLabel("Motivo o fuente").fill("Comunicado de la naviera");
    await ferry.getByRole("button", { name: "Guardar archivo del horario" }).click();
    await ferry.getByText(/Comprueba la fecha y la hora de fin/).waitFor();
    await ferry.getByLabel("Fecha de llegada (si cambia el día)").fill("2027-02-07");
    const downloadingPatch = file.waitForEvent("download");
    await ferry.getByRole("button", { name: "Guardar archivo del horario" }).click();
    const filename = path.join(directory, "ferry-horario.json");
    await (await downloadingPatch).saveAs(filename);
    const patch = JSON.parse(await readFile(filename, "utf8"));
    assert.deepEqual(patch.edits, { start: ["2027-02-06", "09:20"], end: ["2027-02-07", "08:10"] });
    assert.equal(await file.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await offline.close();
    assert.deepEqual(errors, []);

    const api = base + "/api/trips/" + patch.trip;
    async function change(clock) {
      assert.ok((await page.request.post(api + "/proposals", { data: { booking: "ferry-a", time: clock, reason: "Puerto" } })).ok());
      const { changes: [latest] } = await (await page.request.get(api)).json();
      assert.ok((await page.request.post(api + "/changes/" + latest.id + "/approve", { data: {} })).ok());
    }
    await change("10:00");
    await button("Cambios").click();
    async function review(input = filename) {
      await button("Aplicar horario de una copia sin conexión").click();
      await dialog.getByLabel("Archivo del horario sin conexión").setInputFiles(input);
      await button("Comparar horarios").click();
      await dialog.getByRole("heading", { name: "Revisar horario" }).waitFor();
    }
    await review();
    await dialog.getByText("En la copia original · 2027-02-06 · 09:50").waitFor();
    await dialog.getByLabel("Elegir valor de Salida").selectOption("file");
    await change("10:10");
    await button("Guardar propuesta revisada").click();
    await dialog.getByText("En el viaje · 2027-02-06 · 10:10").waitFor();
    await dialog.getByLabel("Elegir valor de Salida").selectOption("trip");
    await button("Guardar propuesta revisada").click();
    await dialog.waitFor({ state: "hidden" });
    const row = page.locator("article.change").filter({ hasText: "Propuesta de horario sin conexión" });
    await row.locator("summary").click();
    await row.getByText(/Llegada 11:50 → 08:10/).waitFor();
    await review();
    await dialog.getByText("Esta propuesta ya está pendiente de aprobación.").waitFor();
    await button("Cerrar").click();
    await row.getByRole("button", { name: "Aprobar cambio" }).click();
    await page.locator('dialog [data-action="approve"]').click();
    await row.getByText("Confirmado", { exact: true }).waitFor();
    await review();
    await dialog.getByText("Esta propuesta ya está aprobada.").waitFor();
    const state = await (await page.request.get(api)).json();
    const leg = state.bookings.find(b => b.id === "ferry-a");
    assert.deepEqual([leg.depart, leg.arriveDate, leg.arrive], ["10:10", "2027-02-07", "08:10"]);
    await button("Cerrar").click();
    const alternative = { name: "otra-salida.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ ...patch, reason: "Nueva alternativa", edits: { ...patch.edits,
        start: ["2027-02-06", "09:40"] } })) };
    await review(alternative);
    await dialog.getByLabel("Elegir valor de Salida").selectOption("file");
    await button("Guardar propuesta revisada").click();
    await row.getByRole("button", { name: "Rechazar propuesta" }).click();
    await page.locator('dialog [data-action="decline"]').click();
    await row.getByText("Cerrada", { exact: true }).waitFor();
    await review(alternative);
    await dialog.getByText("Propuesta cerrada.", { exact: true }).waitFor();
    const after = await (await page.request.get(api)).json();
    assert.deepEqual(after.bookings, state.bookings);
    assert.deepEqual(after.notices, state.notices);
    assert.equal(after.changes.length, state.changes.length + 1);
    console.log(engine.name() + " móvil · horario nocturno sin red, conflictos y reimportación tras aprobar o rechazar.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2], process.argv[3]).catch(error => { console.error(error); process.exitCode = 1; });
