const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

async function run(base, directory) {
  const browser = await chromium.launch();
  try {
    const mobile = { viewport: { width: 360, height: 800 }, isMobile: true };
    const page = await browser.newPage(mobile);
    const dialog = page.getByRole("dialog");
    const button = name => page.getByRole("button", { name, exact: true });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    await button("Ideas").click();
    await button("Nueva idea").click();
    await dialog.getByLabel("Lugar o plan").fill("Mercado <sur>");
    await dialog.getByLabel("Nota", { exact: true }).fill("Entrada A");
    await dialog.getByLabel("Compartir con todo el grupo").check();
    await button("Guardar idea").click();
    await dialog.waitFor({ state: "hidden" });
    await button("Guardar copia").click();
    await dialog.getByText("Opciones de la copia y otros formatos", { exact: true }).click();
    await dialog.getByLabel("Ideas para la copia HTML").selectOption("shared");
    await dialog.getByLabel("Incluir coordenadas y el mapa de la copia HTML").check();
    const downloading = page.waitForEvent("download");
    await button("Descargar copia HTML").click();
    const copy = path.join(directory, "ideas-offline.html");
    await (await downloading).saveAs(copy);
    await button("Cerrar").click();
    const offline = await browser.newContext({ ...mobile, offline: true });
    const file = await offline.newPage();
    const errors = [];
    file.on("pageerror", e => errors.push(e.message));
    file.on("request", r => { if (/^https?:/.test(r.url())) errors.push(r.url()); });
    await file.goto(pathToFileURL(copy).href);
    const section = file.locator("#trip-ideas");
    await section.getByRole("button", { name: "Editar idea" }).click();
    const existing = section.getByRole("group", { name: "Editar Mercado <sur>" });
    await existing.getByLabel("Nota").fill("Entrada B");
    await existing.getByText("Editar coordenadas",{exact:true}).click();
    await existing.getByLabel("Latitud").fill("0");
    await existing.getByLabel("Longitud").fill("123");
    async function download(group, name) {
      const next = file.waitForEvent("download");
      await group.getByRole("button", { name: "Guardar archivo de la idea" }).click();
      const output = path.join(directory, name);
      await (await next).saveAs(output);
      return output;
    }
    const edited = await download(existing, "idea-editada.json");
    const payload = JSON.parse(await readFile(edited, "utf8"));
    assert.deepEqual(payload.edits, { note: "Entrada B", point: [0, 123] });
    await section.getByRole("button", { name: "Nueva idea personal" }).click();
    const fresh = section.getByRole("group", { name: "Nueva idea personal" });
    await fresh.getByLabel("Lugar o plan").fill("Visitar el puerto");
    const created = await download(fresh, "idea-nueva.json");
    assert.ok(await file.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await offline.close();
    assert.deepEqual(errors, []);

    const api = base + "/api/trips/" + payload.trip;
    const update = async (version, note) => {
      const response = await page.request.post(api + "/ideas/" + payload.id, { data: {
        name: "Mercado municipal", day: "2027-02-09", shared: true, lat: null, lon: null, note, version,
      } });
      assert.equal(response.status(), 200);
    };
    await update(1, "Entrada C");
    async function review(filename) {
      if (!(await button("Importar idea editada").isVisible())) {
        await page.getByText("Recuperar una idea sin conexión", { exact: true }).click();
      }
      await button("Importar idea editada").click();
      await dialog.getByLabel("Archivo de la idea sin conexión").setInputFiles(filename);
      await button("Revisar idea").click();
      await dialog.getByRole("heading", { name: "Revisar idea editada" }).waitFor();
    }
    await review(edited);
    await dialog.getByText("En el viaje · Entrada C").waitFor();
    await dialog.getByLabel("Elegir valor de Nota").selectOption("file");
    await update(2, "Entrada D");
    await button("Aplicar cambios revisados").click();
    await dialog.getByText("En el viaje · Entrada D").waitFor();
    await dialog.getByLabel("Elegir valor de Nota").selectOption("trip");
    await button("Aplicar cambios revisados").click();
    await dialog.waitFor({ state: "hidden" });
    const [saved] = (await (await page.request.get(api)).json()).ideas;
    assert.deepEqual([saved.name, saved.note, saved.day, saved.lat, saved.lon], ["Mercado municipal", "Entrada D", "2027-02-09", 0, 123]);
    await review(created);
    await dialog.getByText("Se creará como idea personal.").waitFor();
    await button("Aplicar cambios revisados").click();
    await dialog.waitFor({ state: "hidden" });
    await review(created);
    await dialog.getByText("El viaje ya contiene estos valores.").waitFor();
    assert.equal((await (await page.request.get(api)).json()).ideas.length, 2);
    console.log("Chromium móvil · creación y edición de ideas sin red, importación repetida y conflicto durante la revisión.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2], process.argv[3]).catch(error => { console.error(error); process.exitCode = 1; });
