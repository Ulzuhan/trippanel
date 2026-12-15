const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    async function upload(name, text) {
      await button("Añadir reserva").click();
      await dialog.getByRole("button", { name: "Importar reservas", exact: true }).click();
      await dialog.getByLabel("Archivos de la reserva").setInputFiles({
        name, mimeType: "text/plain", buffer: Buffer.from(text),
      });
      await button("Preparar importación").click();
      await dialog.getByRole("heading", { name: "Resultado de la importación" }).waitFor();
    }
    const csv = "id,tipo,fecha,origen,destino,salida\nA,ferry,2027-02-07,Bohol,Leyte,10:35\nB,ferry";
    await upload("viaje.csv", csv);
    await dialog.getByText("La fila tiene un número distinto de columnas.").waitFor();
    await dialog.getByRole("button", { name: "Revisar" }).click();
    assert.equal(await dialog.getByLabel("Hora de salida", { exact: true }).inputValue(), "10:35");
    assert.equal(await dialog.getByRole("checkbox", { checked: true }).count(), 0);
    await dialog.getByRole("checkbox", { name: "Alex" }).check();
    await button("Confirmar y guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    await upload("viaje.csv", csv);
    await dialog.getByText("Ya guardada", { exact: true }).waitFor();
    await button("Ver reserva").click();
    await dialog.getByText("Información de la reserva",{exact:true}).click();
    await dialog.getByText("Archivo CSV", { exact: true }).waitFor();
    await button("Ver aportación original").click();
    await dialog.locator("pre").filter({ hasText: "destino: Leyte" }).waitFor();
    await button("Cerrar").click();

    const priorDay = ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:medianoche@trippanel",
      "DTSTART:20270206T161500Z", "CATEGORIES:FLIGHT", "SUMMARY:Vuelo PR2680",
      "DESCRIPTION:Origen: Cebú\\nDestino: Manila\\nFin de facturación: 2027-02-06 16:45+01:00",
      "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    await upload("vuelo-medianoche.ics", priorDay);
    await dialog.getByRole("button", { name: "Revisar" }).click();
    assert.equal(await dialog.getByLabel("Hora de salida", { exact: true }).inputValue(), "00:15");
    assert.equal(await dialog.getByLabel("Fecha", { exact: true }).inputValue(), "2027-02-07");
    assert.equal(await dialog.getByLabel("Cierre de equipaje", { exact: true }).inputValue(), "23:45");
    assert.equal(await dialog.getByLabel("Fecha del cierre si es el día anterior").inputValue(), "2027-02-06");
    assert.equal(await dialog.getByText(/La hora completa queda en la nota privada/).count(), 0);
    assert.doesNotMatch(await dialog.getByLabel("Nota privada").inputValue(), /2027-02-06 23:45\+08:00/);
    await dialog.getByRole("checkbox", { name: "Alex" }).check();
    await button("Confirmar y guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });

    const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:reserva-k",
      "DTSTART:20270208T231000Z", "SUMMARY:Confirmación", "LOCATION:Muelle 3",
      "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    await upload("citas.ics", ics);
    await button("Cerrar").click();
    await button("Cambios").click();
    await page.locator("#app").getByText(/Evento 1.+Confirmación/).waitFor();
    await button("Revisar").click();
    await dialog.getByRole("combobox", { name: "Tipo de reserva" }).selectOption("transfer");
    assert.equal(await dialog.getByLabel("Hora de salida", { exact: true }).inputValue(), "07:10");
    assert.equal(await dialog.getByLabel("Fecha", { exact: true }).inputValue(), "2027-02-09");
    await button("Descartar borrador").click();
    await dialog.waitFor({ state: "hidden" });
    await button("Viaje").click();
    await upload("tripit-trips.csv", await readFile(path.join(__dirname, "../fixtures/tripwaffle-tripit.csv")));
    await dialog.getByText("El exportador indica que este viaje no tiene reservas.").waitFor();
    await dialog.getByRole("listitem").filter({ hasText: "TP204" }).getByRole("button", { name: "Revisar" }).click();
    assert.equal(await dialog.getByLabel("Fecha", { exact: true }).inputValue(), "2027-02-06");
    assert.equal(await dialog.getByLabel("Hora de salida", { exact: true }).inputValue(), "23:45");
    assert.equal(await dialog.getByLabel("Fecha de llegada (si cambia el día)").inputValue(), "2027-02-07");
    assert.equal(await dialog.getByLabel(/Zona horaria del aeropuerto de salida/).inputValue(), "Asia/Tokyo");
    assert.equal(await dialog.getByRole("checkbox", { checked: true }).count(), 0);
    await dialog.getByRole("checkbox", { name: "Alex" }).check();
    await button("Confirmar y guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    await upload("tripit-trips.csv", await readFile(path.join(__dirname, "../fixtures/tripwaffle-tripit.csv")));
    await dialog.getByRole("listitem").filter({ hasText: "TP204" }).getByRole("button", { name: "Ver reserva" }).click();
    const tracking = dialog.locator(".flight-status");
    await tracking.locator("summary").click();
    assert.equal(await tracking.getByLabel(/Fecha de salida en el aeropuerto/).inputValue(), "2027-02-07");
    assert.match(await tracking.locator("[data-public-flight]").getAttribute("href"), /\/TP\/204\?year=2027&month=2&date=7$/);
    await button("Cerrar").click();
    const tripsy = await readFile(path.join(__dirname, "fixtures/tripsy-itinerario-ficticio.csv"));
    await upload("itinerario.csv", tripsy);
    await dialog.getByRole("listitem").filter({ hasText: "Vuelo de muestra" }).getByRole("button", { name: "Revisar" }).click();
    assert.equal(await dialog.getByLabel("Origen", { exact: true }).inputValue(), "NRT");
    assert.equal(await dialog.getByLabel("Destino", { exact: true }).inputValue(), "CEB");
    assert.equal(await dialog.getByLabel("Hora de salida", { exact: true }).inputValue(), "23:45");
    assert.equal(await dialog.getByLabel("Localizador privado").inputValue(), "FICT-V01");
    assert.equal(await dialog.getByRole("checkbox", { checked: true }).count(), 0);
    await dialog.getByRole("checkbox", { name: "Sam" }).check();
    await button("Confirmar y guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    await upload("itinerario.csv", tripsy);
    await dialog.getByRole("listitem").filter({ hasText: "Vuelo de muestra" }).getByText("Ya guardada").waitFor();
    await dialog.getByRole("listitem").filter({ hasText: "Visita sin fecha segura" }).getByRole("button", { name: "Revisar" }).click();
    assert.equal(await dialog.getByLabel("Fecha", { exact: true }).inputValue(), "");
    assert.equal(await dialog.getByLabel("Tipo de reserva").inputValue(), "");
    console.log("Chromium móvil · CSV de Tripsy y TripWaffle, zonas horarias, ICS, revisión y reimportación verificados.");
  } finally {
    await browser.close();
  }
}

check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
