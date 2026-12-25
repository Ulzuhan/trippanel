const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const english = require("../src/en.json");

async function exercise(browser, base, lang) {
  const tr = text => lang === "en" ? english[text] : text;
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const button = label => page.getByRole("button", { name: tr(label), exact: true });
  const dialog = page.getByRole("dialog");
  async function fits() {
    assert.ok(await page.evaluate(() => [document.documentElement, ...document.querySelectorAll("dialog[open]")]
      .every(item => item.scrollWidth <= item.clientWidth + 1)));
  }
  await page.goto(base + "/?lang=" + lang);
  await button("Abrir viaje de ejemplo").click();
  await button("Hoy").waitFor();
  await button("Añadir reserva").click();
  const kind = dialog.locator('select[name="kind"]');
  await kind.waitFor();
  assert.ok((await kind.boundingBox()).height >= 44, "Selector de tipo de reserva accesible al tacto");
  await page.keyboard.press("Escape");
  await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.evaluate(() => {
    const labels = [...document.querySelectorAll(".tp-day .tp-event-copy")];
    return document.documentElement.scrollWidth <= 321 && labels.length > 0
      && labels.every(el => el.clientWidth >= 100 && el.scrollWidth <= el.clientWidth + 1);
  }), "Itinerario legible con texto ampliado");
  await button("Añadir reserva").click();
  await button("Guardar reserva").click();
  const summary = dialog.locator('[role="alert"]:not(:empty)');
  await summary.waitFor();
  assert.ok(await summary.evaluate(el => el.getBoundingClientRect().top >=
    el.closest("dialog").querySelector("header").getBoundingClientRect().bottom), "Errores visibles bajo la cabecera");
  // The native close event restores keyboard focus on the next rendering cycle.
  await dialog.evaluate(el => el.addEventListener("close", () => el.setAttribute("data-restored", ""), {once:true}));
  await page.keyboard.press("Escape");
  await page.locator("dialog[data-restored]").waitFor({state:"attached"});
  await page.evaluate(() => document.documentElement.style.removeProperty("font-size"));
  // Un cambio de pestaña desde el pie debe mostrar el comienzo de la vista elegida.
  for (const tab of ["Viaje", "Hoy", "Cambios", "Viaje"]) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    assert.ok(await page.evaluate(() => scrollY > 0), lang + " · Antes de cambiar a " + tab);
    await button(tab).click();
    assert.equal(await page.evaluate(() => scrollY), 0, tab);
  }
  const path = base + "/api/trips/" + new URL(page.url()).searchParams.get("viaje");
  const view = async () => (await page.request.get(path)).json();
  async function edit() {
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("FICT-A7");
    await dialog.getByRole("button", { name: /^(Ver reserva|View booking)/ }).click();
    await button("Corregir o cancelar").click();
    await fits();
  }
  await edit();
  await dialog.getByLabel(tr("Terminal de salida"), { exact: true }).fill("T4");
  await dialog.getByLabel(tr("Hora de salida"), { exact: true }).fill("15:35");
  await dialog.getByLabel(tr("Motivo o fuente")).fill("T4 confirmada");
  await button("Proponer cancelación").click();
  await button("Volver a la corrección").click();
  assert.equal(await dialog.getByLabel(tr("Terminal de salida"), { exact: true }).inputValue(), "T4");
  await page.route("**/booking-changes", async route => {
    // The transaction committed but the response never reached the traveller.
    const response = await route.fetch();
    assert.ok(response.ok(), await response.text());
    await route.abort();
  }, { times: 1 });
  await button("Guardar propuesta").click();
  await dialog.locator('[role="alert"]:not(:empty)').waitFor();
  await button("Guardar propuesta").click();
  await dialog.waitFor({ state: "hidden" });
  const changed = page.locator("article.change.pending");
  await changed.getByText("T4", { exact: true }).waitFor();
  assert.equal((await view()).changes.length, 1);
  assert.notEqual((await view()).bookings.find(b => b.id === "flight-a").departureTerminal, "T4");
  await fits();
  // La tabla puede partirse o el contador salir de pantalla sin desbordar el documento.
  for (const [width, size] of [[320, 200], [390, 200], [768, 100], [360, 100], [320, 100]]) {
    await page.setViewportSize({ width, height: 720 });
    await page.evaluate(size => {
      document.documentElement.style.fontSize = size + "%";
      // Al cambiar de cabecera móvil a escritorio, matchMedia vuelve a dibujar la vista.
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    }, size);
    const aligned = await changed.evaluate(article => {
      const [before, after] = [...article.querySelectorAll('[role="columnheader"]')].map(el => el.getBoundingClientRect());
      const rows = [...article.querySelectorAll(".diff > div:not(.diff-head)")];
      return before.right <= after.left && rows.length >= 2 && rows.every(row => {
        const was = row.querySelector(".was"), now = row.querySelector(".now");
        return Math.abs(was.getBoundingClientRect().left - before.left) < 1
          && Math.abs(now.getBoundingClientRect().left - after.left) < 1
          && [was, now].every(el => el.scrollWidth <= el.clientWidth + 1);
      });
    });
    assert.ok(aligned, `Comparación en ${lang}, ${width} px al ${size}%`);
    const count = await button("Cambios").locator(".count").evaluate(el => el.getBoundingClientRect().toJSON());
    assert.ok(count.width > 0 && count.left >= 0 && count.right <= width + 1,
      `Contador en ${lang}, ${width} px al ${size}% (${count.left}–${count.right})`);
  }
  await button("Aprobar cambio").click();
  await changed.waitFor({ state: "detached" });
  assert.equal((await view()).bookings.find(b => b.id === "flight-a").departureTerminal, "T4");
  await button("Viaje").click();
  await edit();
  await button("Proponer cancelación").click();
  await dialog.getByLabel(tr("Motivo o fuente")).fill("Aviso del operador");
  await button("Proponer cancelación").click();
  await button("Revisar cancelación").click();
  await fits();
  await page.keyboard.press("Escape");
  assert.ok((await view()).bookings.some(b => b.id === "flight-a"));
  await button("Revisar cancelación").click();
  await button("Cancelar solo en TripPanel").click();
  await dialog.waitFor({ state: "hidden" });
  await page.locator("article.change").getByText(tr("Cancelada en TripPanel"), { exact: true }).waitFor();
  const final = await view();
  assert.equal(final.cancelled[0].id, "flight-a");
  assert.ok(!final.bookings.some(b => b.id === "flight-a"));
  assert.equal(final.changes.length, 2);
  await button("Viaje").click();
  const booking = { kind: "flight", date: final.date, from: "Norte", to: "Sur", depart: "12:10",
    locator: "FICT-DUP", travelers: ["alex"] };
  const saved = await page.request.post(path + "/bookings", { data: booking });
  assert.ok(saved.ok(), await saved.text());
  await button("Añadir reserva").click();
  await dialog.getByLabel(tr("Origen"), { exact: true }).fill(booking.from);
  await dialog.getByLabel(tr("Destino"), { exact: true }).fill(booking.to);
  await dialog.getByLabel(tr("Hora de salida"), { exact: true }).fill("13:20");
  await dialog.getByLabel(tr("Localizador privado"), { exact: true }).fill(booking.locator);
  await button("Guardar reserva").click();
  await dialog.getByRole("heading", { name: tr("Posible duplicado") }).waitFor();
  assert.equal((await view()).bookings.length, final.bookings.length + 1);
  await dialog.getByRole("button", { name: /^(Ver reserva|View booking)/ }).click();
  await button("Volver a la comparación").click();
  await button("Es otra reserva, guardar ambas").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await view()).bookings.length, final.bookings.length + 2);
  // Only the second leg already exists. The first cannot leak into the itinerary before confirmation.
  await button("Añadir reserva").click();
  await dialog.getByLabel(tr("Origen"), { exact: true }).fill("Inicio");
  await dialog.getByLabel(tr("Destino"), { exact: true }).fill(booking.from);
  await dialog.getByLabel(tr("Hora de salida"), { exact: true }).fill("07:15");
  await dialog.getByLabel(tr("Localizador privado"), { exact: true }).fill("FICT-PRIMERO");
  assert.ok((await button("Añadir otro tramo").boundingBox()).height >= 44);
  await button("Añadir otro tramo").tap();
  const last = dialog.locator("[data-leg]");
  await last.getByLabel(tr("Origen"), { exact: true }).fill(booking.from);
  await last.getByLabel(tr("Destino"), { exact: true }).fill(booking.to);
  await last.getByLabel(tr("Hora de salida"), { exact: true }).fill("13:40");
  await last.getByLabel(tr("Localizador de este tramo"), { exact: true }).fill(booking.locator);
  await last.getByLabel("Alex").check();
  await button("Guardar reserva").click();
  await dialog.getByRole("heading", { name: tr("Posible duplicado") }).waitFor();
  await dialog.getByText(/Tramo 2 de 2|Leg 2 of 2/).waitFor();
  assert.equal((await view()).bookings.length, final.bookings.length + 2);
  await fits();
  await dialog.locator("[data-save-distinct]").click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await view()).bookings.length, final.bookings.length + 4);
  assert.deepEqual(errors, []);
  await fits();
  await page.close();
}

async function run(base) {
  const engine = process.env.TRIPPANEL_REVIEW_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    for (const lang of ["es", "en"]) await exercise(browser, base, lang);
    console.log(engine.name() + " a 320 px · corrección, reintento, comparación y cancelación local en ES y EN.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
