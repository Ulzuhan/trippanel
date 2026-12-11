const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

async function run(base, directory) {
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
    });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    await button("Preparativos").click();
    await button("Añadir al equipaje").click();
    await page.getByLabel("Artículo de equipaje").fill("Repelente personal");
    await button("Guardar preparativo").click();
    await page.getByRole("checkbox", { name: /Repelente personal/ }).waitFor();
    await button("Añadir tarea").click();
    await page.getByLabel("Tarea", { exact: true }).fill("Recoger billetes");
    await page.getByLabel("Fecha (opcional)").fill("2027-02-06");
    assert.equal(await page.getByLabel("Responsable").isVisible(), false);
    await page.getByLabel("Visibilidad").selectOption("group");
    await page.getByLabel("Responsable").selectOption("sam");
    await button("Guardar preparativo").click();
    await page.getByRole("checkbox", { name: /Recoger billetes.*Sam/ })
      .waitFor();
    await button("Mis tareas y equipaje").click();
    assert.equal(
      await page.getByRole("checkbox", { name: /Recoger billetes/ }).count(),
      0,
    );
    await button("Preparativos del grupo").click();
    await page.getByLabel("Día del viaje").selectOption("2027-02-06");
    assert.equal(
      await page.getByRole("checkbox", { name: /Repelente/ }).count(),
      0,
    );
    await page.getByLabel("Día del viaje").selectOption("");
    const url = base + "/api/trips/" +
      new URL(page.url()).searchParams.get("viaje");
    const items = (await (await page.request.get(url)).json()).checklist;
    const task = items.find((i) => i.kind === "task");
    const packing = items.find((i) => i.kind === "packing");

    await button("Guardar copia").click();
    await page.getByText("Opciones de la copia y otros formatos", { exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      button("Descargar copia HTML").click(),
    ]);
    const htmlFile = path.join(directory, "agenda.html"),
      changesFile = path.join(directory, "cambios.json");
    await download.saveAs(htmlFile);
    await button("Cerrar").click();
    const offline = await browser.newContext({ offline: true });
    const file = await offline.newPage();
    file.on("pageerror", (e) => errors.push(e.message));
    file.on("request", (req) => {
      if (/^https?:/.test(req.url())) {
        errors.push("Petición de red desde la copia offline");
      }
    });
    await file.goto(pathToFileURL(htmlFile).href);
    await file.getByRole("checkbox", { name: "Repelente personal" }).check();
    await file.getByRole("checkbox", { name: "Recoger billetes" }).check();
    const [patch] = await Promise.all([
      file.waitForEvent("download"),
      file.getByRole("button", { name: "Guardar cambios de preparativos" })
        .click(),
    ]);
    await patch.saveAs(changesFile);
    const changeData = await fs.readFile(changesFile, "utf8");
    assert.equal(changeData.includes("Repelente"), false);
    assert.equal(JSON.parse(changeData).items.length, 2);
    await offline.close();

    const edit = await page.request.post(url + "/checklist/" + task.id, {
      data: { ...task, name: "Recoger los billetes nuevos" },
    });
    assert.equal(edit.status(), 200);
    await page.getByText("Plantillas y recuperación", { exact: true }).click();
    await button("Importar cambios sin conexión").click();
    await page.locator('input[type="file"]').setInputFiles(changesFile);
    await button("Revisar cambios").click();
    await page.getByText(/Recoger los billetes nuevos · Ha cambiado/).waitFor();
    await button("Aplicar cambios compatibles").click();
    await page.getByText(/Repelente personal · Actualizado/).waitFor();
    await page.getByText(/Recoger los billetes nuevos · Conflicto/).waitFor();
    await button("Cerrar").click();
    assert.equal(
      await page.getByRole("checkbox", { name: /Repelente/ }).isChecked(),
      true,
    );
    const check = page.getByRole("checkbox", {
      name: /Recoger los billetes nuevos/,
    });
    assert.equal(await check.isChecked(), false);
    await Promise.all([
      page.waitForResponse((r) =>
        r.url() === url + "/checklist/" + task.id + "/status"
      ),
      check.check(),
    ]);
    await page.locator(
      'input[data-check-id="' + task.id + '"][data-version="3"]',
    ).waitFor();
    const saved = (await (await page.request.get(url)).json()).checklist;
    assert.ok(
      saved.find((i) => i.id === packing.id).done &&
        saved.find((i) => i.id === task.id).done,
    );
    assert.deepEqual(errors, []);
    console.log(
      "Chrome móvil · listas, asignación, copia sin red, importación y conflicto verificados.",
    );
  } finally {
    await browser.close();
  }
}
run(process.argv[2], process.argv[3]).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
