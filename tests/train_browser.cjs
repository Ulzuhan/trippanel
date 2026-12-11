const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Añadir reserva").click();
    await dialog.getByLabel("Tipo de reserva").selectOption("train");
    await dialog.getByText("Detalles del trayecto", { exact: true }).click();
    for (const [label, value] of [
      ["Fecha", "2027-02-06"], ["Estación de origen", "Estación de prueba"], ["Estación de destino", "Estación final"],
      ["Hora de salida", "23:10"], ["Hora de llegada", "06:20"], ["Fecha de llegada (si cambia el día)", "2027-02-07"],
      ["Número de tren", "IC 734"], ["Andén de salida", "8A"], ["Coche y asiento privados", "C3-12A"],
    ]) {
      await dialog.getByLabel(label, { exact: true }).fill(value);
    }
    await dialog.getByRole("checkbox", { name: "Alex" }).check();
    await button("Guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    await button("Reservas y billetes").click();
    await dialog.getByLabel("Tipo de reserva").selectOption("train");
    await dialog.getByRole("searchbox").fill("734");
    const row = dialog.getByRole("listitem");
    await row.getByText("Estación de prueba → Estación final").waitFor();
    assert.equal(await row.count(), 1);
    await row.getByRole("button", { name: "Ver reserva" }).click();
    await dialog.getByText("8A", { exact: true }).waitFor();
    await dialog.getByText("C3-12A", { exact: true }).waitFor();
    console.log("Chromium móvil · alta, búsqueda y detalle privado de un tren nocturno verificados.");
  } finally {
    await browser.close();
  }
}

check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
