const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    const dialog = page.getByRole("dialog");
    const button = name => page.getByRole("button", { name, exact: true });
    const source = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
    const csv = source("ferry.csv", "id,tipo,fecha,origen,destino,salida\nA,ferry,2027-02-07,Bohol,Leyte,10:35\nB,ferry");
    const email = source("llegada.eml", "From: reservas@example.invalid\r\nSubject: Llegada al puerto\r\n\r\nEstá reservado.");
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    const uploads = [];
    await page.route(/\/import-batches\/[^/?]+\/\d+$/, async route => {
      if (route.request().method() === "POST") {
        uploads.push(route.request().url().split("/").pop());
        if (uploads.length === 1) await hold;
      }
      await route.continue();
    });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Añadir reserva").click();
    await button("Importar reservas").click();
    await dialog.getByLabel("Archivos de la reserva").setInputFiles([csv, email, source("vacío.csv", "")]);
    const firstRequest = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith("/0"));
    await button("Preparar importación").click();
    await firstRequest;
    await button("Pausar tras este archivo").click();
    release();
    await dialog.getByText("vacío.csv · Formato, nombre o tamaño no admitido.").waitFor();
    assert.deepEqual(uploads, ["0"]);
    await button("Cerrar").click();
    await page.reload();
    await button("Cambios").click();
    await button("Importar reservas").click();
    await button("Ver mis lotes").click();
    await button("ferry.csv").click();
    await dialog.getByRole("heading", { name: "Recibo del lote" }).waitFor();
    await dialog.getByLabel("Archivos del viaje").setInputFiles(source("llegada.eml", "otro"));
    await button("Retomar con estos archivos").click();
    await dialog.getByRole("alert").filter({ hasText: "no coincide" }).waitFor();
    await dialog.getByLabel("Archivos del viaje").setInputFiles([email, csv]);
    await button("Retomar con estos archivos").click();
    await dialog.getByText("1 entrada · 0 incidencias").waitFor();
    assert.deepEqual(uploads, ["0", "1"]);
    await dialog.getByRole("listitem").filter({ hasText: "ferry.csv" }).getByRole("button").click();
    await dialog.getByText("La fila tiene un número distinto de columnas.").waitFor();
    await dialog.getByRole("button", { name: "Revisar", exact: true }).click();
    assert.equal(await dialog.getByRole("checkbox", { checked: true }).count(), 0);
    await dialog.getByRole("checkbox", { name: "Alex" }).check();
    await button("Confirmar y guardar reserva").click();
    await dialog.getByText("Reserva guardada", { exact: true }).waitFor();
    await button("Ver reserva").click();
    await dialog.getByText("Información de la reserva",{exact:true}).click();
    await dialog.getByText("Archivo CSV", { exact: true }).waitFor();
    await button("Volver al archivo").click();
    await button("Volver al lote").click();
    await dialog.getByRole("listitem").filter({ hasText: "llegada.eml" }).getByRole("button").click();
    await button("Ver correo").click();
    await dialog.getByText(/Remitente sin verificar/).waitFor();
    await button("Preparar reserva nueva").click();
    await dialog.getByRole("heading", { name: "Revisar importación" }).waitFor();
    assert.equal(await dialog.getByRole("checkbox", { checked: true }).count(), 0);
    await button("Volver al archivo").click();
    await button("Volver al lote").click();
    await button("Ver mis lotes").click();
    await dialog.getByText(/2 de 2 preparados/).waitFor();
    console.log("Chromium móvil · selección mixta, pausa, reapertura, huellas, correo y confirmación por viajero.");
  } finally { await browser.close(); }
}
check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
