const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function run(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true });
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Cambios").click();
    await button("Abrir bandeja").click();
    await button("Carpeta de correo").click();
    await dialog.getByLabel("Usuario del buzón").fill("viajero");
    await dialog.getByLabel("Contraseña de aplicación del buzón").fill("clave-de-prueba");
    await dialog.getByLabel("Nombre de la carpeta").fill("Filipinas");
    await button("Conectar carpeta").click();
    await button("Leer ahora").click();
    await dialog.getByText(/Procesados: 1 · Omitidos: 0/).waitFor();
    assert.ok(!(await dialog.innerHTML()).includes("clave-de-prueba"));
    await button("Activar lectura automática").click();
    await button("Desactivar lectura automática").click();
    await button("Desconectar carpeta").click();
    await button("Confirmar desconexión").click();
    await page.getByRole("button", {name:/^Ver correo · Confirmación de ferry/}).click();
    await dialog.getByRole("heading", { name: "Confirmación de ferry" }).waitFor();
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await button("Cerrar").click();
    // An open tab can outlive a server rollback to a version without IMAP metadata.
    await page.route("**/mail", async route => {
      const response = await route.fetch();
      const inbox = await response.json();
      delete inbox.imap;
      await route.fulfill({ response, json: inbox });
    });
    await button("Abrir bandeja").click();
    await page.getByRole("button", {name:/^Ver correo · Confirmación de ferry/}).waitFor();
    assert.equal(await button("Carpeta de correo").count(), 0);
    console.log("Chromium móvil · carpeta personal, lectura manual, sincronización opcional y recibo tras desconexión.");
  } finally { await browser.close(); }
}
run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
