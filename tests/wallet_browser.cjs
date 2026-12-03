const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { join } = require("node:path");
const { chromium } = require("playwright");

async function run(base, directory) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true });
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("FICT-A7");
    await dialog.getByRole("button", { name: "Ver reserva" }).click();
    await button("Mi cartera").click();
    const pass = join(directory, "ejemplo.pkpass");
    await dialog.getByLabel("Archivo .pkpass").setInputFiles(pass);
    await button("Guardar pase de Apple").click();
    const external = [];
    page.on("request", req => {
      if (new URL(req.url()).origin !== new URL(base).origin) external.push(req.url());
    });
    await button("Consultar datos de embarque").click();
    await dialog.getByRole("heading", { name: "Datos de mi pase" }).waitFor();
    for (const value of ["5J572", "F12", "Delayed", "+45 min"]) {
      await dialog.getByText(value, { exact: true }).waitFor();
    }
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    assert.deepEqual(external, []);
    await button("Volver a mi cartera").click();
    const [download] = await Promise.all([
      page.waitForEvent("download"), dialog.getByRole("link", { name: "Abrir pase .pkpass" }).click(),
    ]);
    assert.equal(download.suggestedFilename(), "pase.pkpass");
    assert.deepEqual(await readFile(await download.path()), await readFile(pass));
    const google = "https://pay.google.com/gp/v/save/dW5v.ZG9z.dHJlcw";
    const visits = [];
    await page.route("https://pay.google.com/**", async route => {
      visits.push(route.request().url());
      await route.fulfill({ contentType: "text/plain", body: "Google Wallet de prueba" });
    });
    await dialog.getByLabel("Enlace del operador").fill(google);
    await button("Guardar enlace de Google").click();
    await button("Abrir en Google Wallet").waitFor();
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    assert.equal(await page.locator("body").evaluate(el => el.innerHTML.includes("dHJlcw")), false);
    await button("Quitar pase de Apple").click();
    await button("Volver a mi cartera").click();
    await dialog.getByRole("link", { name: "Abrir pase .pkpass" }).waitFor();
    await button("Quitar pase de Apple").click();
    await button("Confirmar retirada").click();
    await button("Guardar pase de Apple").waitFor();
    assert.equal(await button("Consultar datos de embarque").count(), 0);
    assert.deepEqual(visits, []);
    await button("Abrir en Google Wallet").click();
    await page.waitForURL(google);
    assert.deepEqual(visits, [google]);
    console.log("Chromium móvil · guardar, abrir y quitar el pase original de una reserva.");
  } finally { await browser.close(); }
}
run(process.argv[2], process.argv[3]).catch(error => { console.error(error); process.exitCode = 1; });
