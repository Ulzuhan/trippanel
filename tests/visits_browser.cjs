const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true });
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    for (const [kind, name, label] of [
      ["restaurant", "Casa Lila", "Nombre del restaurante"],
      ["activity", "Observatorio", "Nombre de la actividad"],
    ]) {
      await button("Añadir reserva").click();
      await dialog.getByLabel("Tipo de reserva").selectOption(kind);
      await dialog.getByText("Detalles del trayecto", { exact: true }).click();
      for (const [field, value] of [[label, name], ["Fecha", "2027-02-08"],
        ["Hora de inicio (opcional)", "23:15"], ["Hora de fin", "01:00"], ["Fecha de fin (si cambia el día)", "2027-02-09"],
        ["Dirección o punto de encuentro privado", "Puerta violeta"], ["Plazas reservadas (privado)", "4"]]) {
        await dialog.getByLabel(field, { exact: true }).fill(value);
      }
      await dialog.getByRole("checkbox", { name: "Alex" }).check();
      await button("Guardar reserva").click();
      await dialog.waitFor({ state: "hidden" });
    }
    await button("Reservas y billetes").click();
    await dialog.getByLabel("Tipo de reserva").selectOption("activity");
    await dialog.getByRole("searchbox").fill("violeta");
    const row = dialog.getByRole("listitem");
    await row.getByText("Observatorio", { exact: true }).waitFor();
    assert.equal(await row.count(), 1);
    await row.getByRole("button", { name: "Ver reserva" }).click();
    for (const value of ["Puerta violeta", "4"]) await dialog.getByText(value, { exact: true }).waitFor();
    await dialog.getByText(/9 feb.*2027/).waitFor();
    await button("Corregir o cancelar").click();
    await dialog.getByLabel("Hora de fin", { exact: true }).fill("01:30");
    await dialog.getByLabel("Motivo o fuente").fill("Regreso confirmado");
    await button("Guardar propuesta").click();
    const proposal = page.locator("article.change").filter({ hasText: "Observatorio" });
    await proposal.locator("summary").click();
    await proposal.getByText("Fin 01:00 → 01:30").waitFor();
    await proposal.getByRole("button", { name: "Aprobar cambio" }).click();
    await page.locator('dialog [data-action="approve"]').click();
    await proposal.getByText("Confirmado", { exact: true }).waitFor();
    console.log("Chromium móvil · restaurante, actividad nocturna, búsqueda privada y cambio de fin aprobado.");
  } finally {
    await browser.close();
  }
}

check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
