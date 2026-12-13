const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { chromium, webkit } = require("playwright");

async function run(base) {
  const engine = process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: {width: 320, height: 720}, isMobile: true });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const dialog = page.getByRole("dialog");
    const button = name => page.getByRole("button", { name, exact: true });
    const file = dialog.locator('input[type="file"]');
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("naviera");
    await dialog.getByRole("button", {name: /Ver reserva/}).click();
    await button("Añadir documento").click();
    await button("Volver a la reserva").click();
    assert.equal(await button("Añadir documento").evaluate(b => b === document.activeElement), true);
    await button("Añadir documento").click();
    assert.equal(await dialog.locator("input:checked").count(), 0);
    await dialog.getByLabel("Sam", {exact: true}).check();
    const ticket = await readFile(path.join(__dirname, "../fixtures/billete-ferry.pdf"));
    const name = "QR-" + "A".repeat(78) + ".pdf";
    await file.setInputFiles({name: "genérico.pdf", mimeType: "application/pdf", buffer: ticket});
    const fileName = dialog.getByLabel("Nombre del archivo con extensión", {exact: true});
    assert.equal(await fileName.inputValue(), "genérico.pdf");
    await fileName.fill(name);
    assert.equal(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1), true);
    let saved = 0;
    await page.route(/\/api\/trips\/[^/]+\/documents$/, async route => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      if (++saved === 1) return route.abort("failed");
      await route.fulfill({response});
    });
    await button("Guardar documento").click();
    await dialog.getByRole("alert").filter({hasText: "evitar duplicados"}).waitFor();
    assert.equal(await dialog.getByLabel("Sam", {exact: true}).isChecked(), true);
    await button("Guardar documento").click();
    await dialog.getByText("Documento guardado.", { exact: true }).waitFor();
    assert.equal(saved, 2);
    const link = dialog.getByRole("link", {name: /QR-AAA/});
    assert.equal(await link.count(), 1);
    assert.equal(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1), true);
    const url = await link.getAttribute("href");
    const response = await page.request.get(base + url);
    assert.deepEqual(await response.body(), ticket);
    assert.ok(response.headers()["content-disposition"].includes("filename*=UTF-8''" + name));
    await dialog.getByText("Gestionar documentos").click();
    await button("Sustituir " + name).click();
    assert.equal(await dialog.getByLabel("Sam", {exact: true}).isChecked(), true);
    await dialog.getByLabel("Sam", {exact: true}).uncheck();
    await file.setInputFiles(path.join(__dirname, "../web/app-icon.png"));
    await button("Confirmar sustitución").click();
    await dialog.getByText("Documento guardado.", { exact: true }).waitFor();
    await button("Volver a los resultados").click();
    assert.equal(await dialog.getByRole("searchbox").inputValue(), "naviera");
    await dialog.getByRole("searchbox").fill("app-icon");
    assert.equal(await dialog.getByRole("listitem").count(), 1);
    await button("Cerrar").click();
    await button("Guardar copia").click();
    await dialog.getByRole("checkbox", {name: /app-icon.png/}).check();
    await dialog.getByText(/Billetes seleccionados · 1 de/).waitFor();
    await button("Cerrar").click();
    const next = new URL(page.url());
    next.searchParams.set("lang", "en");
    await page.goto(next.href);
    await page.getByRole("button", {name: /Bookings and tickets/}).click();
    await dialog.getByRole("searchbox").fill("app-icon.png");
    await dialog.locator('[data-action="directory-detail"]').click();
    await dialog.getByText("Manage documents").click();
    await button("Add document").click();
    await dialog.getByText("Share this document with").waitFor();
    assert.equal(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1), true);
    assert.deepEqual(errors, []);
    console.log(engine.name(), "· documentos personales, reintento, sustitución y selección sin red en ES/EN a 320 px.");
  } finally {
    await browser.close();
  }
}

run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
