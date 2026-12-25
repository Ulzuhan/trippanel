const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true });
    const dialog = page.getByRole("dialog");
    const button = name => page.getByRole("button", { name, exact: true });
    await page.clock.setFixedTime(new Date("2027-02-08T08:00:00+08:00"));
    await page.goto(base);
    await button("Crear viaje").click();
    await dialog.getByLabel("Nombre del viaje").fill("Alquiler en Cebú");
    await dialog.getByLabel("Tu nombre").fill("Alex");
    await dialog.getByLabel("Fecha de inicio").fill("2027-02-08");
    await dialog.getByLabel("Zona horaria").fill("Asia/Manila");
    await dialog.getByRole("button", { name: "Crear viaje" }).click();
    await button("Añadir reserva").click();
    await dialog.getByLabel("Tipo de reserva").selectOption("car");
    await dialog.getByText("Detalles del trayecto", { exact: true }).click();
    for (const [label, value] of [
      ["Fecha", "2027-02-08"], ["Oficina de recogida", "Terminal Norte"], ["Oficina de devolución", "Puerto Sur"],
      ["Hora de recogida", "09:00"], ["Hora de devolución", "11:00"], ["Fecha de devolución (si cambia el día)", "2027-02-11"],
      ["Instrucciones privadas de devolución", "Buzón violeta"],
    ]) await dialog.getByLabel(label, { exact: true }).fill(value);
    await dialog.getByRole("checkbox", { name: "Alex" }).check();
    await button("Guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    const ticket = page.locator("article.ticket");
    async function destination() {
      const link = ticket.getByRole("link", { name: "Cómo llegar" });
      return new URL(await link.getAttribute("href")).searchParams.get("destination");
    }
    await button("Hoy").click();
    await ticket.locator(".tp-next-count").getByText("Recogida", { exact: true }).waitFor();
    await ticket.locator(".ticket-heading").getByText(/lun 8 feb/).waitFor();
    assert.equal(await destination(), "Terminal Norte");
    await page.clock.setFixedTime(new Date("2027-02-11T10:00:00+08:00"));
    await button("Hoy").click();
    await ticket.locator(".tp-next-count").getByText("Devolución", { exact: true }).waitFor();
    await ticket.locator(".ticket-heading").getByText(/jue 11 feb/).waitFor();
    assert.equal(await destination(), "Puerto Sur");
    await button("Viaje").click();
    const date = page.getByLabel("Día del viaje", { exact: true });
    await date.fill("2027-02-09");
    await page.locator(".row").filter({ hasText: "Terminal Norte" }).getByText(/Coche de alquiler/).waitFor();
    await date.fill("2027-02-11");
    const row = page.locator(".row").filter({ hasText: "Puerto Sur" });
    await row.getByText("11:00", { exact: true }).waitFor();
    await button("Mostrar mapa").click();
    await page.getByText("Añadir ubicaciones", { exact: true }).click();
    const dropoff = page.locator(".map-panel li").filter({ hasText: "Puerto Sur" });
    await dropoff.getByText(/Devolución · 11:00/).waitFor();
    await dropoff.getByRole("button", { name: "Ubicar" }).click();
    await dialog.locator(".coords summary").click();
    await dialog.getByLabel("Latitud").fill("10.3");
    await dialog.getByLabel("Longitud").fill("123.9");
    await button("Guardar ubicación").click();
    await dialog.waitFor({ state: "hidden" });
    await button("Hoy").click();
    assert.equal(await destination(), "10.3,123.9");
    await button("Viaje").click();
    await button("Todos los días").click();
    await button("Reservas y billetes").click();
    await dialog.getByLabel("Tipo de reserva").selectOption("car");
    await dialog.getByRole("searchbox").fill("violeta");
    assert.equal(await dialog.getByRole("listitem").count(), 1);
    await dialog.getByRole("button", { name: /^Ver reserva/ }).click();
    await dialog.getByText("Buzón violeta", { exact: true }).waitFor();
    await button("Corregir o cancelar").click();
    await dialog.getByLabel("Hora de devolución", { exact: true }).fill("12:15");
    await dialog.getByLabel("Motivo o fuente").fill("Prórroga confirmada");
    await button("Guardar propuesta").click();
    const change = page.locator("article.change").filter({ hasText: "Puerto Sur" });
    await change.locator("summary").click();
    await change.getByText("Devolución 11:00 → 12:15").waitFor();
    await change.getByRole("button", { name: "Aprobar cambio" }).click();
    await page.locator('dialog [data-action="approve"]').click();
    await change.getByText("Confirmado", { exact: true }).waitFor();
    console.log("Chromium móvil · alquiler, indicaciones de recogida y devolución, día intermedio y prórroga aprobada.");
  } finally {
    await browser.close();
  }
}
check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
