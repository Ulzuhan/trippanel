const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true });
    const dialog = page.getByRole("dialog");
    const button = name => page.getByRole("button", { name, exact: true });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Añadir reserva").click();
    await dialog.getByLabel("Tipo de reserva").selectOption("car");
    for (const [label, value] of [
      ["Fecha", "2027-02-08"], ["Oficina de recogida", "Terminal Norte"], ["Oficina de devolución", "Puerto Sur"],
      ["Hora de recogida", "09:00"], ["Hora de devolución", "11:00"], ["Fecha de devolución (si cambia el día)", "2027-02-11"],
      ["Instrucciones privadas de devolución", "Buzón violeta"],
    ]) await dialog.getByLabel(label, { exact: true }).fill(value);
    await dialog.getByRole("checkbox", { name: "Alex" }).check();
    await button("Guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    const date = page.getByLabel("Día del viaje", { exact: true });
    await date.fill("2027-02-09");
    await page.locator(".row").filter({ hasText: "Terminal Norte" }).getByText(/Coche de alquiler/).waitFor();
    await date.fill("2027-02-11");
    const row = page.locator(".row").filter({ hasText: "Puerto Sur" });
    await row.getByText("11:00", { exact: true }).waitFor();
    await button("Mostrar mapa").click();
    await page.locator(".map-panel li").filter({ hasText: "Puerto Sur" }).getByText(/Devolución · 11:00/).waitFor();
    await button("Todos los días").click();
    await button("Reservas y billetes").click();
    await dialog.getByLabel("Tipo de reserva").selectOption("car");
    await dialog.getByRole("searchbox").fill("violeta");
    assert.equal(await dialog.getByRole("listitem").count(), 1);
    await button("Ver reserva").click();
    await dialog.getByText("Buzón violeta", { exact: true }).waitFor();
    await button("Proponer horario").click();
    await dialog.getByLabel("Hora de devolución", { exact: true }).fill("12:15");
    await dialog.getByLabel("Motivo o fuente").fill("Prórroga confirmada");
    await button("Guardar propuesta").click();
    const change = page.locator("article.change").filter({ hasText: "Puerto Sur" });
    await change.getByText("Devolución 11:00 → 12:15").waitFor();
    await change.getByRole("button", { name: "Aprobar cambio" }).click();
    await change.getByText("Confirmado", { exact: true }).waitFor();
    console.log("Chromium móvil · alquiler, día intermedio, oficina de devolución y prórroga aprobada.");
  } finally {
    await browser.close();
  }
}
check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
