const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true });
    const dialog = page.getByRole("dialog");
    const button = name => page.getByRole("button", { name, exact: true });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Añadir reserva").click();
    const kind = dialog.getByLabel("Tipo de reserva", { exact: true });
    const origin = dialog.getByLabel("Origen", { exact: true });
    await origin.fill("Muelle de prueba");
    await dialog.getByText("Detalles del trayecto", { exact: true }).click();
    await dialog.getByLabel("Terminal de salida", { exact: true }).fill("T1");
    await kind.selectOption("ferry");
    assert.equal(await origin.inputValue(), "Muelle de prueba");
    await kind.selectOption("flight");
    assert.equal(await origin.inputValue(), "Muelle de prueba");
    assert.equal(await dialog.getByLabel("Terminal de salida", { exact: true }).inputValue(), "T1");
    await button("Importar reservas").click();
    await button("Volver al alta manual").click();
    assert.equal(await origin.inputValue(), "Muelle de prueba");
    assert.equal(await button("Importar reservas").evaluate(el => el === document.activeElement), true);
    await button("Importar reservas").click();
    await button("Pegar texto o enlace").click();
    await dialog.getByLabel("Texto de la reserva").fill([
      "Localizador: VIAJE-803", "Tramo 1: Ferry", "2027-02-08", "Origen: Cebú", "Destino: Bohol", "Salida: 08:30",
      "Tramo 2: Ferry", "2027-02-08", "Origen: Bohol", "Destino: Cebú", "Salida: 17:30",
    ].join("\n"));
    await button("Preparar borrador").click();
    const second = dialog.getByRole("group", { name: "Tramo 2", exact: true });
    assert.equal(await second.getByLabel("Destino", { exact: true }).inputValue(), "Cebú");
    const segmentType = second.getByLabel("Tipo de tramo", { exact: true });
    await second.getByLabel("Destino", { exact: true }).fill("Cebú corregido");
    await segmentType.selectOption("flight");
    await segmentType.selectOption("ferry");
    assert.equal(await second.getByLabel("Destino", { exact: true }).inputValue(), "Cebú corregido");
    await button("Añadir otro tramo").click();
    await dialog.getByRole("group", { name: "Tramo 3", exact: true }).getByRole("button", { name: "Quitar tramo" }).click();
    await dialog.getByRole("group", { name: "Viajeros", exact: true }).getByLabel("Alex").check();
    await second.getByLabel("Sam").check();
    await second.getByLabel("Nota privada del tramo").fill("Cabina de vuelta");
    assert.equal(await dialog.getByRole("status").count(), 0);
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    await button("Confirmar y guardar reserva").click();
    await dialog.waitFor({ state: "hidden" });
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("VIAJE-803");
    assert.equal(await dialog.getByRole("listitem").count(), 2);
    await dialog.getByRole("listitem").filter({ hasText: "Tramo 1 de 2" }).getByRole("button", { name: "Ver reserva" }).click();
    await dialog.getByRole("button", { name: /Tramo 2 de 2/ }).click();
    await dialog.getByText("Información de la reserva",{exact:true}).click();
    await dialog.getByText("Cabina de vuelta", { exact: true }).waitFor();
    await dialog.getByText("Sam", { exact: true }).waitFor();
    await button("Volver a los resultados").click();
    assert.equal(await dialog.getByRole("searchbox").inputValue(), "VIAJE-803");
    assert.equal(await dialog.getByRole("listitem").filter({ hasText: "Tramo 1 de 2" })
      .getByRole("button", { name: "Ver reserva" }).evaluate(el => el === document.activeElement), true);
    await button("Cerrar").click();
    await verifyTicketTimes(dialog, button);
    await verifyRetry(page, dialog, button, 1);
    await verifyRetry(page, dialog, button, 2);
    console.log("Chromium móvil · revisión de dos tramos, viajeros, búsqueda y navegación entre billetes.");
  } finally {
    await browser.close();
  }
}

async function verifyTicketTimes(dialog, button) {
  await button("Añadir reserva").click();
  const origin = dialog.getByLabel("Origen", { exact: true });
  await button("Guardar reserva").click();
  const errors = dialog.getByRole("alert");
  await errors.getByRole("heading", { name: "Revisa estos campos" }).waitFor();
  await errors.getByRole("button", { name: "Completa Origen." }).click();
  assert.equal(await origin.evaluate(el => el === document.activeElement), true);
  await origin.fill("Madrid");
  await dialog.getByLabel("Destino", { exact: true }).fill("Manila");
  await dialog.getByLabel("Número de vuelo", { exact: true }).fill("TP123");
  await button("Convertir horas del billete").click();
  for (const [label, value] of [
    ["Fecha local de salida", "2027-02-06"], ["Hora local de salida", "19:30"], ["Zona horaria de salida", "Europe/Madrid"],
    ["Hora local de cierre de equipaje", "18:30"], ["Fecha local de llegada", "2027-02-07"],
    ["Hora local de llegada", "20:00"], ["Zona horaria de llegada", "Asia/Manila"],
  ]) await dialog.getByLabel(label, { exact: true }).fill(value);
  await button("Ver horas en la agenda").click();
  await dialog.getByRole("heading", { name: "Horas en la agenda · hora de Manila" }).waitFor();
  await dialog.getByText(/7 feb 2027 · 02:30/).waitFor();
  await button("Aplicar a la reserva").click();
  assert.equal(await origin.inputValue(), "Madrid");
  assert.equal(await dialog.getByLabel("Fecha", { exact: true }).inputValue(), "2027-02-07");
  assert.equal(await dialog.getByLabel("Hora de llegada", { exact: true }).inputValue(), "20:00");
  assert.equal(await dialog.getByLabel("Cierre de equipaje", { exact: true }).inputValue(), "01:30");
  await button("Guardar reserva").click();
  await dialog.waitFor({ state: "hidden" });
}

async function verifyRetry(page, dialog, button, legs) {
  let saves = 0;
  let interruptRefresh = false;
  const bookingsRoute = /\/api\/trips\/[^/?]+\/bookings$/;
  const refreshRoute = /\/api\/trips\/[^/?]+\?drafts=first$/;
  await page.route(bookingsRoute, async route => {
    assert.equal(route.request().method(), "POST");
    assert.equal((route.request().postDataJSON().additionalLegs || []).length, legs - 1);
    const committed = await route.fetch();
    assert.equal(committed.status(), 200, await committed.text());
    if (++saves === 1) {
      await route.abort("failed");
    } else {
      interruptRefresh = true;
      await route.fulfill({ response: committed });
    }
  });
  await page.route(refreshRoute, async route => {
    if (interruptRefresh) {
      interruptRefresh = false;
      await route.abort("failed");
    } else {
      await route.continue();
    }
  });
  await button("Añadir reserva").click();
  await dialog.getByLabel("Tipo de reserva").selectOption("ferry");
  await dialog.getByLabel("Origen", { exact: true }).fill("Puerto ficticio");
  await dialog.getByLabel("Destino", { exact: true }).fill("Isla ficticia");
  await dialog.getByLabel("Hora de salida", { exact: true }).fill("09:30");
  const locator = "REINTENTO-" + legs;
  await dialog.getByLabel("Localizador privado", { exact: true }).fill(locator);
  if (legs === 2) {
    await dialog.getByRole("button", { name: "Añadir otro tramo" }).click();
    const second = dialog.getByRole("group", { name: "Tramo 2", exact: true });
    await second.getByLabel("Origen", { exact: true }).fill("Isla ficticia");
    await second.getByLabel("Destino", { exact: true }).fill("Puerto ficticio");
    await second.getByLabel("Hora de salida", { exact: true }).fill("16:00");
    await second.getByLabel("Alex").check();
  }
  await button("Guardar reserva").click();
  await dialog.getByRole("alert").waitFor();
  assert.equal(saves, 1);
  assert.equal(await dialog.getByRole("alert").evaluate(el => el === document.activeElement), true);
  await button("Guardar reserva").click();
  await dialog.waitFor({ state: "hidden" });
  await page.getByText("Reserva guardada. La agenda se actualizará cuando recupere la conexión.").waitFor();
  await page.reload();
  await button("Reservas y billetes").click();
  await dialog.getByRole("searchbox").fill(locator);
  assert.equal(await dialog.getByRole("listitem").count(), legs);
  if (legs === 2) {
    await dialog.getByText(/Tramo 1 de 2/).waitFor();
    await dialog.getByText(/Tramo 2 de 2/).waitFor();
  }
  assert.equal(saves, 2);
  await page.unroute(bookingsRoute);
  await page.unroute(refreshRoute);
  await button("Cerrar").click();
}
check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
