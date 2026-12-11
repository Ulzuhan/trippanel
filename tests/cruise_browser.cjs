const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    const page = await context.newPage();
    const dialog = page.getByRole("dialog");
    const button = name => page.getByRole("button", { name, exact: true });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Añadir reserva").click();
    await dialog.getByLabel("Tipo de reserva").selectOption("cruise");
    await dialog.getByText("Detalles del trayecto", { exact: true }).click();
    const fields = async (scope, pairs) => {
      for (const [label, value] of pairs) await scope.getByLabel(label, { exact: true }).fill(value);
    };
    await fields(dialog, [["Fecha", "2027-02-08"], ["Puerto de salida", "Cebú"], ["Puerto de llegada", "Coron"],
      ["Hora de salida", "18:00"], ["Hora de llegada", "07:00"], ["Fecha de llegada (si cambia el día)", "2027-02-10"],
      ["Nombre del barco", "Aurora"], ["Camarote privado", "C-21"]]);
    await dialog.getByLabel("Alex", { exact: true }).check();
    await button("Añadir etapa del crucero").click();
    const second = dialog.getByRole("group", { name: "Tramo 2", exact: true });
    assert.equal(await second.getByLabel("Puerto de salida").inputValue(), "Coron");
    assert.equal(await second.getByLabel("Fecha del tramo").inputValue(), "2027-02-10");
    assert.equal(await second.getByLabel("Nombre del barco").inputValue(), "Aurora");
    assert.equal(await second.getByLabel("Camarote privado").inputValue(), "");
    await fields(second, [["Fecha del tramo", "2027-02-12"], ["Puerto de llegada", "Manila"], ["Hora de salida", "17:30"],
      ["Hora de llegada", "09:00"], ["Fecha de llegada (si cambia el día)", "2027-02-13"]]);
    await second.getByLabel("Alex", { exact: true }).check();
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await button("Guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    const date = page.getByLabel("Día del viaje", { exact: true });
    await date.fill("2027-02-09");
    await page.getByText(/Día de navegación/).waitFor();
    await date.fill("2027-02-11");
    await page.getByRole("heading", { name: "Escala en Coron" }).waitFor();
    await button("Mostrar mapa").click();
    await page.locator(".map-unlocated summary").click();
    await page.locator(".map-panel li").filter({ hasText: "Coron" }).getByText(/^Escala ·/).waitFor();
    await date.fill("2027-02-10");
    await page.locator(".map-panel li").filter({ hasText: "Coron" }).getByText(/Llegada a puerto · 07:00/).waitFor();
    await button("Reservas y billetes").click();
    await dialog.getByLabel("Tipo de reserva").selectOption("cruise");
    await dialog.getByRole("searchbox").fill("C-21");
    assert.equal(await dialog.getByRole("listitem").count(), 1);
    await dialog.getByRole("button", { name: "Ver reserva" }).click();
    await dialog.getByRole("heading", { name: "Etapas del crucero" }).waitFor();
    await dialog.getByText("C-21", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: /Etapa 2 de 2/ }).click();
    await dialog.getByRole("heading", { name: "Coron → Manila" }).waitFor();
    assert.equal(await dialog.getByText("C-21", { exact: true }).count(), 0);
    const trip = new URL(page.url()).searchParams.get("viaje");
    const path = base + "/api/trips/" + trip;
    const view = await (await page.request.get(path)).json();
    const arrival = view.bookings.find(b => b.portCall);
    assert.ok((await page.request.post(path + "/bookings/" + arrival.id + "/place", {
      data: { slot: "to", version: 0, lat: 12, lon: 120 },
    })).ok());
    const copy = await (await page.request.get(path + "/offline?map=1")).text();
    const offline = await page.context().newPage();
    await page.context().setOffline(true);
    await offline.setContent(copy);
    await offline.getByLabel("Día del viaje").fill("2027-02-11");
    await offline.locator("#offline-stops li").filter({ hasText: /1 · 2027-02-11 · Escala · Coron/ }).waitFor();
    await offline.getByLabel("Día del viaje").fill("2027-02-09");
    assert.equal(await offline.locator("#offline-stops li").count(), 0);
    console.log("Chromium móvil · crucero, continuación desde el puerto, navegación, escala, mapa y camarote por etapa.");
  } finally { await browser.close(); }
}
check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
