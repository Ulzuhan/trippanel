const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    await button("Preparativos").click();
    await button("Añadir al equipaje").click();
    await page.getByLabel("Artículo de equipaje").fill("Adaptador de viaje");
    await button("Guardar preparativo").click();
    if (!(await button("Mis plantillas").isVisible())) {
      await page.getByText("Plantillas y recuperación", { exact: true }).click();
    }
    await button("Mis plantillas").click();
    await button("Guardar una plantilla").click();
    await dialog.getByLabel("Nombre de la plantilla").fill("Viaje a las islas");
    await dialog.getByRole("checkbox", { name: /Adaptador de viaje/ }).check();
    await button("Guardar plantilla").click();
    await dialog.getByText("Viaje a las islas").waitFor();
    await button("Cerrar").click();
    const original = page.url();
    await button("Ajustes").click();
    await button("Duplicar viaje").click();
    await dialog.getByLabel("Nombre del nuevo viaje").fill("Regreso a Filipinas");
    await dialog.getByLabel("Fecha de inicio").fill("2028-03-02");
    await dialog.getByLabel("Ideas visibles").uncheck();
    await dialog.getByLabel("Tareas y equipaje visibles").uncheck();
    await button("Crear copia").click();
    await page.getByRole("heading", { name: "Itinerario por confirmar" }).waitFor();
    assert.notEqual(page.url(), original);
    const leg = page.getByRole("article").filter({ hasText: "Tagbilaran → Cebú" });
    await leg.getByRole("button", { name: "Confirmar reserva" }).click();
    assert.equal(await dialog.getByLabel("Fecha", { exact: true }).inputValue(), "2028-03-02");
    assert.equal(await dialog.getByLabel("Localizador privado").inputValue(), "");
    assert.equal(await dialog.getByRole("checkbox", { checked: true }).count(), 0);
    await dialog.getByRole("checkbox", { name: "Alex" }).check();
    await dialog.getByLabel("Hora de salida").fill("10:00");
    await button("Confirmar y guardar reserva").click();
    await page.getByRole("heading", { name: "Agenda de reservas" }).waitFor();
    await button("Por confirmar (4)").click();
    await page.getByRole("button", { name: "Quitar del plan" }).first().click();
    await button("Quitar tramo previsto").click();
    await button("Por confirmar (3)").waitFor();
    await button("Preparativos").click();
    if (!(await button("Mis plantillas").isVisible())) {
      await page.getByText("Plantillas y recuperación", { exact: true }).click();
    }
    await button("Mis plantillas").click();
    await button("Ver plantilla").click();
    await dialog.getByText("Adaptador de viaje", { exact: false }).waitFor();
    await button("Añadir al viaje").click();
    await page.getByRole("checkbox", { name: /Adaptador de viaje/ }).waitFor();
    if (!(await button("Mis plantillas").isVisible())) {
      await page.getByText("Plantillas y recuperación", { exact: true }).click();
    }
    await button("Mis plantillas").click();
    await button("Ver plantilla").click();
    await dialog.getByText("Aplicada a este viaje.").waitFor();
    assert.equal(await button("Añadir al viaje").count(), 0);
    await button("Eliminar plantilla").click();
    await button("Eliminar plantilla").click();
    await dialog.getByText("Aún no tienes plantillas guardadas.").waitFor();
    assert.deepEqual(errors, []);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log("Chromium móvil · copia de viaje, confirmación individual y plantillas entre viajes verificadas.");
  } finally {
    await browser.close();
  }
}

check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
