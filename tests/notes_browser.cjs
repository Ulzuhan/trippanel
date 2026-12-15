const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

async function run(base, directory) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    await page.getByLabel("Día del viaje").selectOption("2027-02-06");
    await button("Notas de este día").click();
    await button("Escribir nota").click();
    assert.equal(await dialog.getByLabel("Día (opcional)").inputValue(), "2027-02-06");
    await dialog.getByLabel("Título", { exact: true }).fill("Encuentro");
    await dialog.getByLabel("Texto de la nota").fill("Muelle <sur>\nSegundo piso");
    await button("Guardar nota").click();
    await dialog.getByText(/Solo tú/).waitFor();
    await button("Volver a las notas").click();
    await button("Encuentro").waitFor();
    await button("Cerrar").click();

    await button("Guardar copia").click();
    await dialog.getByText("Opciones de la copia y otros formatos", { exact: true }).click();
    await dialog.getByLabel("Notas del viaje que incluir").selectOption("personal");
    const downloaded = page.waitForEvent("download");
    await button("Descargar copia HTML").click();
    const html = path.join(directory, "notas.html");
    await (await downloaded).saveAs(html);
    await button("Cerrar").click();
    const offline = await browser.newContext({ offline: true });
    const file = await offline.newPage();
    file.on("request", r => { if (/^https?:/.test(r.url())) errors.push("Conexión desde la copia HTML"); });
    file.on("pageerror", e => errors.push(e.message));
    await file.goto(pathToFileURL(html).href);
    const editor = file.getByLabel("Texto de Encuentro");
    assert.equal(await editor.inputValue(), "Muelle <sur>\nSegundo piso");
    await editor.fill("Muelle norte\nLlegar a las 16:00");
    const edited = file.waitForEvent("download");
    await file.getByRole("button", { name: "Guardar cambio de esta nota" }).click();
    const changes = path.join(directory, "nota-editada.json");
    await (await edited).saveAs(changes);
    await offline.close();

    await page.locator(".journey-more summary").click();
    await button("Notas del viaje").click();
    await button("Encuentro").click();
    await button("Editar nota").click();
    await dialog.getByLabel("Texto de la nota").fill("Puerta 2");
    await dialog.getByLabel("Compartir con el grupo del viaje").check();
    await button("Guardar nota").click();
    await button("Volver a las notas").click();
    await dialog.getByText("Recuperar una nota sin conexión", { exact: true }).click();
    await button("Importar nota editada").click();
    await dialog.getByLabel("Archivo de la nota editada sin conexión").setInputFiles(changes);
    await button("Revisar texto").click();
    await dialog.getByText(/La nota cambió/).waitFor();
    await dialog.getByText("Puerta 2", { exact: true }).waitFor();
    await dialog.getByText("Grupo · Alex", { exact: true }).waitFor();
    const merged = "Muelle norte\nPuerta 2 a las 16:00";
    await dialog.getByLabel("Texto que se guardará").fill(merged);

    const trip = new URL(page.url()).searchParams.get("viaje");
    const collection = base + "/api/trips/" + trip + "/notes";
    const { items: [note] } = await (await page.request.get(collection)).json();
    const res = await page.request.post(collection + "/" + note.id + "/text", {
      data: { body: "Puerta 3", version: note.version },
    });
    assert.equal(res.status(), 200);
    await button("Guardar texto revisado").click();
    await dialog.getByText("Puerta 3", { exact: true }).waitFor();
    assert.equal(await dialog.getByLabel("Texto que se guardará").inputValue(), merged);
    await dialog.getByLabel("Texto que se guardará").fill("Muelle norte\nPuerta 3 a las 16:00");
    await button("Guardar texto revisado").click();
    await button("Editar nota").waitFor();
    assert.equal(await dialog.locator(".note-body").textContent(), "Muelle norte\nPuerta 3 a las 16:00");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await button("Editar nota").click();
    await button("Eliminar nota").click();
    await button("Confirmar eliminación").click();
    await dialog.getByText("Aún no hay notas en esta página.").waitFor();
    assert.deepEqual(errors, []);
    console.log("Chromium móvil · nota personal, copia sin red y resolución de dos ediciones concurrentes verificadas.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2], process.argv[3]).catch(e => { console.error(e); process.exitCode = 1; });
