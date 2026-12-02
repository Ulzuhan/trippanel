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
    await button("Pegar texto o enlace").click();
    await dialog.getByLabel("Texto de la reserva").fill([
      "Localizador: VIAJE-803", "Tramo 1: Ferry", "2027-02-08", "Origen: Cebú", "Destino: Bohol", "Salida: 08:30",
      "Tramo 2: Ferry", "2027-02-08", "Origen: Bohol", "Destino: Cebú", "Salida: 17:30",
    ].join("\n"));
    await button("Preparar borrador").click();
    const second = dialog.getByRole("group", { name: "Tramo 2", exact: true });
    assert.equal(await second.getByLabel("Destino", { exact: true }).inputValue(), "Cebú");
    await button("Añadir otro tramo").click();
    await dialog.getByRole("group", { name: "Tramo 3", exact: true }).getByRole("button", { name: "Quitar tramo" }).click();
    await dialog.getByRole("group", { name: "Viajeros", exact: true }).getByLabel("Alex").check();
    await second.getByLabel("Sam").check();
    await second.getByLabel("Nota privada del tramo").fill("Cabina de vuelta");
    assert.equal(await dialog.getByRole("status").count(), 0);
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await button("Confirmar y guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("VIAJE-803");
    assert.equal(await dialog.getByRole("listitem").count(), 2);
    await dialog.getByRole("listitem").filter({ hasText: "Tramo 1 de 2" }).getByRole("button", { name: "Ver reserva" }).click();
    await dialog.getByRole("button", { name: /Tramo 2 de 2/ }).click();
    await dialog.getByText("Cabina de vuelta", { exact: true }).waitFor();
    await dialog.getByText("Sam", { exact: true }).waitFor();
    console.log("Chromium móvil · revisión de dos tramos, viajeros, búsqueda y navegación entre billetes.");
  } finally {
    await browser.close();
  }
}
check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
