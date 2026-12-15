const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { chromium } = require("playwright");

async function run(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name) => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    await page.locator(".journey-more summary").click();
    await button("Costes del viaje").click();
    async function add(name, currency, amount, shared, booking) {
      await button(shared ? "Añadir coste compartido" : "Añadir coste personal")
        .click();
      await dialog.getByLabel("Concepto").fill(name);
      await dialog.getByLabel("Fecha del coste").fill("2027-02-06");
      await dialog.getByLabel("Moneda").selectOption(currency);
      if (amount.startsWith("-")) await dialog.getByLabel("Movimiento").selectOption("refund");
      await dialog.getByLabel("Importe", { exact: true }).fill(amount.replace(/^-/, ""));
      assert.match(await dialog.locator("#cost-preview").textContent(), new RegExp(currency));
      if (amount.startsWith("-")) assert.match(await dialog.locator("#cost-preview").textContent(), /-50,25/);
      if (booking) {
        await dialog.getByLabel("Reserva vinculada").selectOption(booking);
      }
      await button("Guardar coste").click();
      await dialog.getByText(name, { exact: true }).waitFor();
    }
    await add("Ferry local", "PHP", "1250,25", false, "ferry-a");
    await add("Reembolso del ferry", "PHP", "-50.25", false);
    await dialog.locator("dd").filter({ hasText: /^1200,00$/ }).waitFor();
    await button("Grupo").click();
    await add("Reserva de taquilla", "EUR", "0.10", true);
    await add("Suplemento del grupo", "EUR", "0.20", true);
    await dialog.locator("dd").filter({ hasText: /^0,30$/ }).waitFor();
    await dialog.getByRole("listitem").filter({
      hasText: "Reserva de taquilla",
    }).getByRole("button", { name: "Editar coste" }).click();
    await dialog.getByLabel("Compartir el coste con todo el grupo").uncheck();
    await button("Guardar coste").click();
    await dialog.getByText("Reembolso del ferry", { exact: true }).waitFor();
    await button("Cerrar").click();
    await button("Guardar copia").click();
    assert.equal(
      await page.getByLabel("Costes que incluir").inputValue(),
      "none",
    );
    await page.getByText("Opciones de la copia y otros formatos", { exact: true }).click();
    await page.getByLabel("Costes que incluir").selectOption("shared");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      button("Descargar copia HTML").click(),
    ]);
    const copy = await fs.readFile(await download.path(), "utf8");
    assert.ok(
      copy.includes("Suplemento del grupo") &&
        !copy.includes("Reembolso del ferry") &&
        !copy.includes("Reserva de taquilla"),
    );
    const tripId = new URL(page.url()).searchParams.get("viaje");
    const invite = await page.request.post(
      base + "/api/trips/" + tripId + "/invite",
      { data: { member: "noa" } },
    );
    const reader = await browser.newContext();
    await reader.request.post(base + "/api/session", { data: {} });
    const joined = await reader.request.post(base + "/api/join", {
      data: { token: (await invite.json()).token },
    });
    assert.equal(joined.status(), 200);
    const readerPage = await reader.newPage();
    await readerPage.goto(base + "/?viaje=" + tripId);
    await readerPage.getByRole("button", { name: "Viaje", exact: true })
      .click();
    await readerPage.locator(".journey-more summary").click();
    await readerPage.getByRole("button", { name: "Costes del viaje" }).click();
    const readerDialog = readerPage.getByRole("dialog");
    await readerDialog.getByText("Suplemento del grupo", { exact: true })
      .waitFor();
    assert.equal(
      await readerDialog.getByRole("button", {
        name: /Editar coste|Añadir coste/,
      }).count(),
      0,
    );
    assert.equal(
      await readerDialog.getByText("Reserva de taquilla").count(),
      0,
    );
    await readerDialog.getByRole("button", { name: "Solo tú" }).click();
    await readerDialog.getByText("Aún no tienes costes personales.").waitFor();
    assert.deepEqual(errors, []);
    console.log(
      "Chromium móvil · importes por moneda, reembolsos, visibilidad y copia elegida verificados.",
    );
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
