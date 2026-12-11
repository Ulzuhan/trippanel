const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium, webkit } = require("playwright");

async function run(base, directory) {
  const engine = process.env.TRIPPANEL_ROUTE_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const mobile = { viewport: { width: 360, height: 800 }, isMobile: true };
    const page = await browser.newPage(mobile);
    const button = name => page.getByRole("button", { name, exact: true });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    const url = base + "/api/trips/" + new URL(page.url()).searchParams.get("viaje");
    const trip = await (await page.request.get(url)).json();
    const day = "2027-02-06";
    for (const [suffix, name, lon] of [["east", "Mercado oriental", 123.95], ["west", "Museo occidental", 123.92]]) {
      const resp = await page.request.post(url + "/ideas/visita-personal-" + suffix, { data: {
        name, lat: 10.30, lon, day, version: 0, shared: false,
      } });
      assert.ok(resp.ok());
    }
    await page.reload();
    await button("Viaje").click();
    const dialog = page.getByRole("dialog");
    const requests = [];
    page.on("request", req => { if (req.url().endsWith("/day-route/driving")) requests.push(req); });
    async function configure(form) {
      await form.getByLabel("Día del recorrido").selectOption(day);
      await form.getByLabel("Punto de partida").selectOption("ferry-a/to");
      await form.getByLabel("Destino del recorrido").selectOption("flight-a/from");
      assert.equal(await form.getByRole("checkbox", { name: "Mercado oriental", exact: true }).isChecked(), true);
    }
    async function checkOrder(form) {
      await form.getByRole("button", { name: "Calcular recorrido" }).click();
      await form.getByRole("heading", { name: "Recorrido propuesto" }).waitFor();
      await form.getByText(/hora límite de la conexión · 185 min/).waitFor();
      const rows = await form.locator("ol li").allTextContents();
      assert.equal(rows.length, 4);
      assert.match(rows[1], /Museo occidental/);
      assert.match(rows[2], /Mercado oriental/);
    }
    await button("Mostrar mapa").click();
    await button("Ordenar paradas").click();
    await configure(dialog);
    await checkOrder(dialog);
    assert.equal(requests.length, 0);
    if (trip.routingAvailable) {
      await dialog.getByLabel("Ordenar por").selectOption("driving");
      await checkOrder(dialog);
      await dialog.getByText(/Conducción estimada/).waitFor();
      assert.equal(requests.length, 1);
      assert.ok(requests[0].postDataJSON().stops.every(p => Object.keys(p).sort().join(",") ===
        (p.key.startsWith("idea/") ? "key,lat,lon" : "key,lat,lon,revision")));
      await dialog.getByText(/Quedan \d+ min para visitas/).waitFor();
    } else {
      assert.equal(await dialog.getByRole("option", { name: "Tiempo de conducción" }).count(), 0);
    }
    const download = page.waitForEvent("download");
    await button("Guardar recorrido en texto").click();
    const filename = path.join(directory, "recorrido.txt");
    await (await download).saveAs(filename);
    assert.match(await readFile(filename, "utf8"), /2\. Museo occidental[\s\S]*3\. Mercado oriental/);
    await button("Cerrar").click();
    await button("Guardar copia").click();
    await dialog.getByText("Opciones de la copia y otros formatos", { exact: true }).click();
    await dialog.getByLabel("Ideas para la copia HTML").selectOption("personal");
    await dialog.getByLabel("Incluir coordenadas y el mapa de la copia HTML").check();
    const copyEvent = page.waitForEvent("download");
    await button("Descargar copia HTML").click();
    const copy = path.join(directory, "ruta-offline.html");
    await (await copyEvent).saveAs(copy);
    // WebKit's offline switch blocks file:// too. In that engine reject all HTTP(S).
    const offline = await browser.newContext({ ...mobile, offline: engine === chromium, serviceWorkers: "block" });
    if (engine === webkit) await offline.route(/^https?:/, route => route.abort("internetdisconnected"));
    const file = await offline.newPage();
    const unexpected = [];
    file.on("pageerror", e => unexpected.push(e.message));
    file.on("request", r => { if (/^https?:/.test(r.url())) unexpected.push(r.url()); });
    await file.goto(pathToFileURL(copy).href);
    const panel = file.locator("#offline-route");
    await panel.getByText("Ordenar paradas", { exact: true }).click();
    await configure(panel);
    await checkOrder(panel);
    assert.equal(await panel.getByRole("option", { name: "Tiempo de conducción" }).count(), 0);
    assert.equal(await file.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(unexpected, []);
    const current = await (await page.request.get(url)).json();
    assert.deepEqual(current.bookings, trip.bookings);
    assert.equal(current.changes.length, trip.changes.length);
    await offline.close();
    // El viaje sigue abierto mientras el operador retira el motor del piloto.
    await page.route(target => target.origin + target.pathname === url, async route => {
      const state = await (await route.fetch()).json();
      await route.fulfill({ json: { ...state, routingAvailable: true } });
    });
    await page.reload();
    await button("Viaje").click();
    await button("Mostrar mapa").click();
    await button("Ordenar paradas").click();
    await configure(dialog);
    for (const reply of [
      route => route.fulfill({ status: 503, json: { error: "El motor de rutas no está disponible." } }),
      route => route.abort("internetdisconnected"),
    ]) {
      await page.route(url + "/day-route/driving", reply, { times: 1 });
      await dialog.getByLabel("Ordenar por").selectOption("driving");
      const beforeFailure = requests.length;
      await button("Calcular recorrido").click();
      await button("Calcular por distancia en línea recta").click();
      await dialog.getByRole("heading", { name: "Recorrido propuesto" }).waitFor();
      assert.equal(await dialog.getByLabel("Ordenar por").inputValue(), "direct");
      assert.match(await dialog.locator("ol").innerText(), /Museo occidental[\s\S]*Mercado oriental/);
      await dialog.getByText(/Distancia en línea recta · .* km/).waitFor();
      assert.equal(await dialog.getByText(/Conducción estimada|Quedan \d+ min para visitas/).count(), 0);
      assert.equal(requests.length, beforeFailure + 1);
    }
    console.log("Motor retirado · las mismas visitas se ordenan en el navegador con una sola consulta al motor.");
    console.log("Recorrido móvil con extremos fijos, visitas ordenadas y descarga en modo avión.");
  } finally { await browser.close(); }
}
run(process.argv[2], process.argv[3]).catch(e => { console.error(e); process.exitCode = 1; });
