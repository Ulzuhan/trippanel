const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function run(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true });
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
    assert.ok(await dialog.getByLabel("Consultar tus viajes, viajeros, horarios y cambios").isChecked());
    assert.ok(!(await dialog.getByLabel("Borrar tus viajes, siempre con confirmación").isChecked()));
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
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
    await create("Solo Oporto");
    if (!(await button("Conectar un asistente").isVisible())) await page.getByText("Preferencias e integraciones", { exact: true }).click();
    await button("Conectar un asistente").click();
    await button("Asistentes de todos tus viajes").click();
    await dialog.getByRole("heading", { name: "Asistentes", exact: true }).waitFor();
    const rows = dialog.locator(".row");
    assert.deepEqual(
      (await rows.allTextContents()).map((text) => text.replace(/\s+/g, " ").replace(/ · Caduca.*/, "")),
      ["Agenda · Todos tus viajes · Crear viajes y editar los tuyos · Lectura", "Solo Oporto · Oporto · Lectura"],
    );
    await button("Revocar", rows.filter({ hasText: "Agenda" })).click();
    await rows.filter({ hasText: "Agenda" }).waitFor({ state: "detached" });
    assert.equal((await mcp(token, "list_trips", {})).status, 401);
    console.log("Chromium móvil · asistentes de todos tus viajes desde el inicio y desde un viaje, crear viaje por MCP y revocar.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
