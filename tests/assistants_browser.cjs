const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");

async function run(base) {
  const browser = await (process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true });
    page.setDefaultTimeout(8000);
    const dialog = page.getByRole("dialog");
    const button = (name, scope = page) => scope.getByRole("button", { name, exact: true });
    async function mcp(token, name, args) {
      const response = await page.request.post(base + "/mcp", {
        headers: { Authorization: "Bearer " + token, Accept: "application/json, text/event-stream" },
        data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        failOnStatusCode: false,
      });
      return { status: response.status(), result: response.ok() ? (await response.json()).result : null };
    }
    async function create(label, extra = []) {
      await dialog.getByLabel("Nombre del asistente").fill(label);
      for (const scope of extra) await dialog.getByLabel(scope).check();
      await button("Crear credencial", dialog).click();
      await dialog.getByRole("heading", { name: "Conectar por MCP" }).waitFor();
      const token = (await dialog.getByLabel("Cabecera Authorization").inputValue()).replace("Bearer ", "");
      await button("Cerrar").click();
      return token;
    }

    await page.goto(base);
    await button("Crear viaje").waitFor();
    // With no trip open, the start screen offers a credential for every trip.
    await button("Asistentes").click();
    await dialog.getByRole("heading", { name: "Asistentes", exact: true }).waitFor();
    await dialog.getByText("OAuth sin configurar").waitFor();
    assert.equal(await dialog.getByLabel("Nombre del asistente").isVisible(), false);
    await dialog.locator(".manual-setup summary").click();
    assert.ok(await dialog.getByLabel("Consultar tus viajes, viajeros, horarios y cambios").isChecked());
    assert.ok(!(await dialog.getByLabel("Borrar en dos pasos los viajes que has creado").isChecked()));
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    const read = dialog.getByLabel("Consultar tus viajes, viajeros, horarios y cambios");
    await read.uncheck();
    await dialog.getByLabel("Nombre del asistente").fill("Agenda");
    await button("Crear credencial", dialog).click();
    await dialog.getByText("Selecciona al menos un permiso.").waitFor();
    assert.ok(await read.evaluate(el => el === document.activeElement));
    await read.check();
    const token = await create("Agenda", ["Crear viajes y editar los tuyos"]);
    const created = await mcp(token, "create_trip", {
      requestId: "web", title: "Oporto", date: "2027-07-01", timezone: "Europe/Lisbon", name: "Mar",
    });
    assert.ok(!created.result.isError, JSON.stringify(created));
    const trip = created.result.structuredContent.id;

    // Inside a trip, the trip dialog creates a credential for that trip and leads to the other one.
    await page.goto(base + "/?viaje=" + trip);
    await button("Viaje").click();
    await page.getByText("Preferencias e integraciones", { exact: true }).click();
    await button("Conectar un asistente").click();
    await dialog.getByRole("heading", { name: "Asistentes de este viaje" }).waitFor();
    assert.equal(await dialog.getByLabel("Crear viajes y editar los tuyos").count(), 0);
    await dialog.locator(".manual-setup summary").click();
    const endpoint = base + "/api/trips/" + trip + "/credentials";
    const original = (await (await page.request.get(endpoint)).json());
    assert.match(await dialog.innerText(), /Permisos en este viaje · Editar este viaje · Lectura/);
    assert.equal(await dialog.getByText("Aún no hay conexiones.").count(), 0);
    const review = dialog.getByLabel(/Aprobar cambios/);
    await review.check();
    const input = dialog.getByLabel("Nombre del asistente");
    await input.fill("Conservar este borrador");
    await page.context().setOffline(true);
    await dialog.getByText(/Sin conexión. El estado de los asistentes/).waitFor();
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await page.route(endpoint, route => route.fulfill({json:{...original, role:"viewer", tripTitle:"Oporto y Braga"}}), {times:1});
    await page.context().setOffline(false);
    await dialog.getByText("Solo para Oporto y Braga · 30 días").waitFor();
    assert.ok(await review.isDisabled() && !(await review.isChecked()));
    assert.equal(await input.inputValue(), "Conservar este borrador");
    assert.equal(await dialog.locator("[data-connections-warning]").textContent(), "");
    await page.route(endpoint, route => route.abort(), {times:1});
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await dialog.getByText(/No se ha podido actualizar el estado/).waitFor();
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await review.waitFor();
    assert.equal(await review.isChecked(), false);
    await create("Solo Oporto");
    if (!(await button("Conectar un asistente").isVisible())) await page.getByText("Preferencias e integraciones", { exact: true }).click();
    await button("Conectar un asistente").click();
    await button("Asistentes de todos tus viajes").click();
    await dialog.getByRole("heading", { name: "Asistentes", exact: true }).waitFor();
    const rows = dialog.locator(".row");
    assert.equal(await rows.count(), 2);
    assert.match(await rows.nth(0).textContent(), /Clave manual · Todos tus viajes/);
    assert.match(await rows.nth(0).textContent(), /Crear viajes y editar los tuyos · Lectura/);
    assert.match(await rows.nth(1).textContent(), /Clave manual · Oporto/);
    assert.match(await rows.nth(1).textContent(), /Permisos actuales · Lectura/);
    await page.keyboard.press("Escape");
    await page.locator(".trip-menu summary").click();
    await button("Asistentes").click();
    await button("Revocar en todos los viajes", rows.filter({ hasText: "Agenda" })).click();
    await dialog.getByText(/Esta clave dejará de funcionar en todos tus viajes/).waitFor();
    assert.equal((await mcp(token, "list_trips", {})).status, 200);
    await button("Confirmar revocación", dialog).click();
    await rows.filter({ hasText: "Agenda" }).waitFor({ state: "detached" });
    assert.equal((await mcp(token, "list_trips", {})).status, 401);
    assert.ok(await rows.filter({hasText:"Solo Oporto"}).isVisible());
    await button("Asistentes de todos tus viajes").click();
    await dialog.locator(".manual-setup summary").click();
    await dialog.getByLabel("Nombre del asistente").fill("Sin perder");
    const pending = page.waitForResponse(r => r.url() === base + "/api/credentials");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await pending;
    assert.equal(await dialog.getByLabel("Nombre del asistente").inputValue(), "Sin perder");
    await button("Cerrar").click();

    const other = (await (await page.request.post(base + "/api/demo", {data:{}})).json()).id;
    await page.goto(base + "/?viaje=" + trip);
    let finish;
    const blocked = new Promise(resolve => {finish = resolve;});
    await page.route(endpoint, async route => { await blocked; await route.continue(); });
    const started = page.waitForRequest(endpoint);
    await page.locator(".trip-menu summary").click();
    await button("Asistentes").click();
    await started;
    await page.getByRole("combobox", {name:"Mis viajes"}).selectOption(other);
    await page.waitForURL("**/?viaje=" + other);
    const completed = page.waitForResponse(endpoint);
    finish();
    await (await completed).finished();
    await page.waitForFunction(() => !document.querySelector('[data-action="assistant"]:disabled'));
    assert.equal(await dialog.isVisible(), false);
    console.log(browser.browserType().name(), "móvil · asistentes de todos tus viajes desde el inicio y desde un viaje, crear viaje por MCP y revocar.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
