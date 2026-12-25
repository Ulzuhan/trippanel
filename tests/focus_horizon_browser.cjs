// Comprobamos el elemento que recibe el teclado tras cada actualización real de React.
const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const origin = process.argv[2];

async function post(page, path, data = {}) {
  const response = await page.request.post(origin + path, { data, failOnStatusCode: true });
  return response.json();
}

async function focused(control) {
  await control.and(control.page().locator(":focus")).waitFor();
  assert.ok(await control.evaluate(el => el === document.activeElement && !el.disabled));
}

async function checkTrip(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  page.setDefaultTimeout(5000);
  const button = name => page.getByRole("button", { name, exact: true });
  const sync = () => Promise.all([page.waitForResponse(r => /\/api\/trips\/[^/]+\?drafts=first$/.test(r.url())), page.evaluate(() => dispatchEvent(new Event("online")))]);
  await post(page, "/api/session");
  const { id } = await post(page, "/api/demo");
  const api = "/api/trips/" + id;
  await page.goto(origin + "/?viaje=" + id);
  for (const tab of ["Viaje", "Cambios", "Hoy"]) {
    await button(tab).press("Enter");
    await focused(button(tab));
    assert.equal(await button(tab).getAttribute("aria-current"), "page");
  }

  const permissions = page.locator(".travel-party summary");
  await permissions.press("Enter");
  await post(page, api + "/replay/m01");
  await sync();
  await focused(permissions);
  assert.ok(await permissions.evaluate(el => el.parentElement.open));

  // El mismo billete tiene un botón de detalle arriba y otro en la agenda.
  const row = page.locator('.today-journey [data-action="detail"][data-id="ferry-a"]');
  await row.focus();
  await post(page, api + "/replay/m02");
  await sync();
  await focused(row);
  assert.ok(await permissions.evaluate(el => el.parentElement.open));
  await row.press("Enter");
  await page.getByRole("dialog").waitFor();
  await page.keyboard.press("Escape");
  await focused(row);

  await post(page, api + "/replay/m03");
  await sync();
  await page.locator('.tp-review-link[data-id="m03"]').press("Enter");
  await focused(button("Cambios"));
  const source = page.locator("#change-source-m03");
  await source.press("Enter");
  const estimate = { arriving: "ferry-a", departing: "flight-a", minimum: 45, maximum: 60, source: "map", version: 0 };
  await post(page, api + "/connection-estimate", estimate);
  await sync();
  await focused(source);
  assert.ok(await source.evaluate(el => el.parentElement.open));
  await page.locator(".pending.change .impact").filter({ hasText: /Faltarían entre 20 y 35 min/ }).waitFor();
  await button("Aprobar cambio").press("Enter");
  await page.locator('dialog [data-action="approve"]').press("Enter");
  await page.locator(".pending.change").waitFor({ state: "detached" });
  await focused(source);

  await post(page, api + "/proposals", {
    booking: "flight-a", time: "13:30", bagDropCloses: "12:45", reason: "Segundo cambio de horario",
  });
  await sync();
  const decline = button("Rechazar propuesta");
  const proposalId = await decline.getAttribute("data-id");
  await decline.press("Enter");
  await page.locator('dialog [data-action="decline"]').press("Enter");
  await page.locator(".pending.change").waitFor({ state: "detached" });
  await focused(page.locator("#change-source-" + proposalId));

  // Tras una segunda aprobación, el cambio anterior queda dentro de dos
  // desplegables. Un mensaje nuevo no debe cerrar ninguno de los dos.
  await post(page, api + "/proposals", {
    booking: "flight-a", time: "13:10", bagDropCloses: "12:25", reason: "Ajuste del operador",
  });
  await sync();
  await button("Aprobar cambio").press("Enter");
  await page.locator('dialog [data-action="approve"]').press("Enter");
  const previous = page.locator(".past-changes");
  await previous.locator(":scope > summary").press("Enter");
  const nested = previous.locator("article.change summary");
  await nested.press("Enter");
  await post(page, api + "/replay/m04");
  await sync();
  await focused(nested);
  assert.ok(await nested.evaluate(el => el.parentElement.open));
  await button("Hoy").press("Enter");
  await page.locator(".today-connection.risk").waitFor();
  await page.close();
}

async function checkAirport(browser, openDialog) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5000);
  const date = "2027-01-04";
  await post(page, "/api/session");
  const { id } = await post(page, "/api/trips", { title: "Último tren", name: "Ana", date, timezone: "Europe/Madrid" });
  const api = "/api/trips/" + id;
  const { me } = await (await page.request.get(origin + api)).json();
  await post(page, api + "/bookings", {
    kind: "train", date, travelers: [me], from: "San Sebastián", to: "Bilbao", depart: "08:00", arrive: "09:03",
  });
  await page.clock.install({ time: new Date(date + "T09:02:00+01:00") });
  await page.goto(origin + "/?viaje=" + id);
  await page.getByRole("button", { name: "Modo aeropuerto" }).press("Enter");
  await page.context().setOffline(true);
  const detail = page.locator(".airport .today-ticket [data-action=detail]");
  await detail.focus();
  if (openDialog) {
    await detail.press("Enter");
    await page.getByRole("dialog").waitFor();
  }
  await page.clock.fastForward(120000);
  if (openDialog) await page.keyboard.press("Escape");
  await page.getByRole("heading", { name: "Sin tramos próximos" }).waitFor();
  await focused(page.getByRole("button", { name: "Volver a Hoy" }));
  await page.close();
}

async function run() {
  const engine = process.env.TRIPPANEL_ROUTE_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    for (const width of [390, 1280]) await checkTrip(browser, width);
    for (const openDialog of [false, true]) await checkAirport(browser, openDialog);
    console.log(engine.name(), "· foco en la agenda, cambios en vivo, decisiones y fin del último tramo sin red.");
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
