const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { writeFile, readFile, readdir } = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const english = require("../src/en.json");
const base = process.argv[2], directory = process.argv[3];
// QR de prueba, texto TEST-TP-010, corrección M y margen de cuatro módulos.
const qr = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAJEAAACRCAAAAADmswX/AAABMElEQVR4nO3TwRYCIQxD0fn/n9Z9TUlhnILHl9UoNL0brtdpuXYDPoLIB5EPIh9EPoh8EPkg8kHkg8hHii6f8b2pFkSIWkXqIJymjqkWRIj6RdWdqr/aggjRaaIwMZYjQvQzoisLIkSHiwqnYdNiCyJEXaJxQmv6VWhBhKhLNJVx/0Lf/QZEvuE/RaG/8GjSRxh+rr41RIi+IQrDakl6JV1X6EOEqFWkEu6NJ9JSRIhaRentwmU1G9CmDxGip0ShK7yNwkNK/yvYECFqEN32KiAiRJtEqnVqu3KkBESIWkX5iFisJgpyRIg2iVTN2LF4gAjRaaL0Z3oFEaLDRWpsLFd9iBD1ixZP08WIEG0XjZP2q6+pIEL0mGhrEPkg8kHkg8gHkQ8iH0Q+iHwQ+ZwnegNEld1SjGfzDgAAAABJRU5ErkJggg==", "base64");

// Dos archivos autorizados de igual nombre, con órdenes de llegada opuestos.
async function checkAudience(browser, lang) {
  const tr = source => lang === "en" ? english[source] : source;
  const page = await browser.newPage({ viewport:{width:320,height:740}, isMobile:true, hasTouch:true });
  const sam = await browser.newContext();
  page.setDefaultTimeout(8000);
  const post = async (context, path, data = {}) =>
    (await context.request.post(base + path, {data, failOnStatusCode:true})).json();
  const button = name => page.getByRole("button", {name:tr(name), exact:true});
  try {
    await post(page, "/api/session");
    await post(sam, "/api/session");
    const {id} = await post(page, "/api/demo");
    const api = "/api/trips/" + id;
    await post(sam, "/api/join", await post(page, api + "/invite", {member:"sam"}));
    const upload = (person, booking, requestId, travelers = []) => post(person, api + "/documents", {
      booking, requestId, name:"QR.png", travelers, file:qr.toString("base64"),
    });
    const incoming = await upload(sam, "ferry-a", "shared", ["alex"]);
    const own = await upload(page, "ferry-a", "own");
    const flight = await upload(page, "flight-a", "flight-own");
    await upload(sam, "flight-a", "flight-shared", ["alex"]);
    const url = base + "/?viaje=" + id + "&lang=" + lang;
    await page.goto(url);
    const links = page.locator(".today-ticket a[data-boarding]");
    await links.first().waitFor();
    const file = doc => api + "/documents/" + doc.id + "?open=1";
    assert.equal(await links.first().getAttribute("href"), file(own));
    assert.equal(await links.count(), 1);
    const ticket = page.locator(".tp-ticket-view");
    const select = ticket.locator("select");
    const original = ticket.locator("a.tp-original");
    await page.locator('.tp-fast [data-action="ticket"]').tap();
    assert.equal(await select.inputValue(), own.id);
    assert.deepEqual(await select.locator("option").allInnerTexts(), [
      "QR.png · " + tr("Solo tú"), "QR.png · " + tr("Compartido contigo"),
      "billete-ferry.pdf · " + tr("Según la reserva"),
    ]);
    assert.equal(await original.getAttribute("href"), file(own));
    assert.ok((await ticket.locator(".tp-paper-access").innerText()).includes(tr("Solo tú")));
    await select.selectOption(incoming.id);
    assert.equal(await original.getAttribute("href"), file(incoming));
    assert.equal(await original.locator("img").getAttribute("src"), file(incoming));
    assert.ok((await ticket.locator(".tp-paper-access").innerText()).includes(tr("Compartido contigo")));
    await page.keyboard.press("Escape");
    await button("Modo aeropuerto").tap();
    const other = page.locator(".boarding-row").filter({hasText:"TPF204"});
    assert.equal(await other.locator("a[data-boarding]").first().getAttribute("href"), file(flight));
    assert.match(await other.innerText(), /Alex.*Sam.*Rai/);
    await button("Guardar copia").tap();
    const docs = page.locator(".offline-form label.check").filter({hasText:/Tagbilaran.*QR.png/});
    assert.equal(await docs.first().locator("input").getAttribute("value"), own.id);
    await page.keyboard.press("Escape");
    // La prioridad por vigencia siempre gana a la del documento exclusivo.
    await post(page, api + "/proposals", {booking:"ferry-a", time:"10:40", reason:"Cambio de prueba"});
    const view = await (await page.request.get(base + api)).json();
    const pending = view.changes.find(c => c.status === "pending" && c.booking === "ferry-a");
    await post(page, api + "/changes/" + pending.id + "/approve");
    const current = await upload(sam, "ferry-a", "replacement", ["alex"]);
    await page.reload();
    assert.equal(await links.first().getAttribute("href"), file(current));
    await button("Volver a Hoy").tap();
    assert.equal(await page.locator(".tp-fast a[data-boarding]").getAttribute("href"), file(current));
    await page.locator('.tp-fast [data-action="ticket"]').tap();
    assert.equal(await select.inputValue(), current.id);
    assert.deepEqual(await select.locator("option").evaluateAll(opts => opts.map(o => o.value)), [current.id, own.id, incoming.id, "ferry-a"]);
    assert.equal(await ticket.locator(".tp-caution").count(), 0);
    await select.selectOption(own.id);
    assert.equal(await original.getAttribute("href"), file(own));
    await ticket.locator(".tp-caution").waitFor();
    assert.equal(await ticket.locator(".tp-hour").first().innerText(), "09:50");
    await page.keyboard.press("Escape");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  } finally {
    await page.close();
    await sam.close();
  }
}

async function run(browser, lang) {
  const tr = source => lang === "en" ? english[source] : source;
  const context = await browser.newContext({ viewport: { width: 320, height: 740 }, isMobile: true,
    hasTouch: true, timezoneId: "Europe/Madrid" });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const failures = [];
  page.on("pageerror", e => failures.push(e.message));
  const dialog = page.getByRole("dialog");
  const button = (label, scope = page) => scope.getByRole("button", { name: tr(label), exact: true });
  const fits = async (target = page) => assert.ok(await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.clock.install({ time: new Date("2027-02-06T07:59:00+08:00") });
  const delay = async route => {
    await new Promise(resolve => setTimeout(resolve, 150));
    await route.continue();
  };
  await page.route("**/api/**", delay);
  const start = performance.now();
  await page.goto(base + "/?lang=" + lang);
  await button("Crear viaje").waitFor();
  const loaded = Math.round(performance.now() - start);
  await button("Crear viaje").click();
  await dialog.locator('[name="title"]').fill("Cebú");
  await dialog.locator('[name="name"]').fill("Alex");
  await dialog.locator('[name="date"]').fill("2027-02-07");
  await dialog.locator('[name="timezone"]').fill("Asia/Manila");
  await button("Crear viaje", dialog).click();
  await button("Añadir reserva").click();
  assert.equal(await dialog.locator('[name="date"]').inputValue(), "2027-02-07");
  await page.keyboard.press("Escape");
  // Un documento puede acreditar la fecha anterior al inicio previsto. Se respeta la extracción.
  await button("Importar mi primera reserva").click();
  await dialog.locator('input[type="file"]').setInputFiles(path.join(__dirname, "../fixtures/billete-ferry.pdf"));
  await button("Preparar importación", dialog).click();
  await dialog.getByText(tr("Fuente del documento"), {exact:true}).waitFor();
  assert.equal(await dialog.locator('[name="date"]').inputValue(), "2027-02-06");
  for (const [name, value] of Object.entries({kind:"ferry", from:"Tagbilaran", to:"Cebú", depart:"09:50", arrive:"11:50"})) {
    assert.equal(await dialog.locator('[name="' + name + '"]').inputValue(), value);
  }
  await dialog.getByRole("checkbox", {name:"Alex", exact:true}).check();
  await button("Confirmar y guardar reserva", dialog).click();
  await dialog.waitFor({state:"hidden"});
  const api = base + "/api/trips/" + new URL(page.url()).searchParams.get("viaje");
  const view = await (await page.request.get(api)).json();
  assert.equal(view.bookings.length, 1);
  const pdf = await readFile(path.join(__dirname, "../fixtures/billete-vuelo.pdf"));
  const response = await page.request.post(api + "/bookings", { data: {
    kind:"flight", flightNumber:"TPF204", date:"2027-02-06", from:"Cebú", to:"Coron", departureTerminal:"T4",
    depart:"17:25", bagDropCloses:"16:40", travelers:[view.me], pdf:pdf.toString("base64"),
  }});
  assert.equal(response.status(), 200, await response.text());
  const flight = (await response.json()).id;
  await page.goto(base + "/?viaje=" + view.id);
  await page.locator(".today-ticket a[data-boarding]").waitFor();
  await fits();
  const before = performance.now();
  await button("Modo aeropuerto").tap();
  const next = page.locator(".airport .boarding-row a[data-boarding]");
  await next.waitFor();
  const elapsed = Math.round(performance.now() - before);
  assert.equal(await next.getAttribute("href"), new URL(api).pathname + "/documents/" + flight + "?open=1");
  await fits();
  // El visor nativo puede ser externo al navegador. La segunda pulsación debe entregar el fichero exacto.
  const opened = context.waitForEvent("response", r => r.url().endsWith("/" + flight + "?open=1"));
  await next.tap();
  const preview = await opened;
  assert.equal(preview.status(), 200);
  assert.match(preview.headers()["content-disposition"], /^inline/);
  assert.deepEqual(await (await page.request.get(preview.url())).body(), pdf);
  for (const extra of context.pages()) if (extra !== page) await extra.close();
  await page.bringToFront();
  await page.reload();
  await button("Volver a Hoy").waitFor();
  await page.clock.fastForward(5 * 3600000);
  await page.locator(".today-ticket").getByText(/TPF204.*T4/).waitFor();
  await page.addStyleTag({content:"html {font-size:200%!important}"});
  await fits();
  await button("Volver a Hoy").click();
  await button("Modo aeropuerto").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("vista"), null);
  assert.equal(await button("Modo aeropuerto").evaluate(b => b === document.activeElement), true);
  await page.goForward();
  await button("Volver a Hoy").waitFor();
  await page.goBack();
  await button("Modo aeropuerto").waitFor();
  const html = await page.request.get(api + "/offline?doc=" + flight);
  assert.equal(html.status(), 200);
  const name = path.join(directory, "viaje-" + lang + ".html");
  await writeFile(name, await html.body());

  // Un documento vigente debe aparecer antes que el billete anterior a la corrección.
  const change = await page.request.post(api + "/booking-changes", {data:{
    booking:flight, revision:0, operation:"correct", reason:"T5", departureTerminal:"T5",
  }});
  assert.ok(change.ok(), await change.text());
  const approval = await page.request.post(api + "/changes/" + (await change.json()).id + "/approve", {data:{}});
  assert.ok(approval.ok(), await approval.text());
  const folder = path.join(directory, "airport-" + lang);
  const zip = await page.request.get(api + "/offline.zip?doc=" + flight);
  assert.ok(zip.ok(), zip.statusText());
  await writeFile(folder + ".zip", await zip.body());
  execFileSync("unzip", ["-q", folder + ".zip", "-d", folder]);
  const itinerary = pathToFileURL(path.join(folder, lang === "en" ? "trip.html" : "viaje.html")).href;
  assert.deepEqual(await readFile(path.join(folder, "adjuntos/0001.pdf")), pdf);
  await button("Guardar copia").click();
  const suggestedName = await dialog.locator(".offline-form b").innerText();
  const savedName = (await readdir(folder)).find(file => file.endsWith(".html"));
  assert.equal(suggestedName, savedName, "La ayuda debe nombrar la agenda de la copia descargada");
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  const updated = await page.request.post(api + "/documents", {data:{
    booking:flight, travelers:[], requestId:"new-pass", name:"TPF204-T5.pdf", file:pdf.toString("base64"),
  }});
  assert.ok(updated.ok(), await updated.text());
  await page.reload();
  await button("Modo aeropuerto").click();
  const passes = page.locator(".airport a[data-boarding]").filter({hasText:/TPF204-T5/});
  assert.equal(await passes.count(), 1);
  const links = passes.locator("..").locator("a[data-boarding]");
  assert.equal(await links.first().innerText(), "TPF204-T5.pdf · " + tr("Solo tú"));
  assert.equal(await links.last().innerText(), tr("Abrir billete anterior"));
  assert.match(await page.locator(".today-ticket").innerText(), /Alex/);

  // Generar el ZIP no garantiza que el viajero lo haya guardado. El estado excluye
  // las descargas no iniciadas y se invalida aunque se conserve el nombre del billete.
  const card = page.locator("[data-copy-card]");
  const receipt = card.locator(".copy-summary");
  await button("Guardar copia").click();
  await dialog.getByRole("checkbox", { name:/TPF204-T5.pdf/ }).check();
  const generate = button("Guardar agenda y billetes (ZIP)", dialog);
  await page.route("**/offline.zip?*", route => route.fulfill({ status:204 }), { times:1 });
  await Promise.all([page.waitForResponse(r => r.url().includes("/offline.zip?")), generate.click()]);
  await page.clock.runFor(1000);
  assert.equal(await receipt.count(), 0);
  const [archive] = await Promise.all([page.waitForEvent("download"), generate.click()]);
  await archive.cancel();
  await dialog.locator("[data-copy-summary]").getByText(tr("Comprueba en Archivos que la descarga terminó y que puedes abrir los billetes sin conexión.")).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  assert.equal(await button("Guardar copia").evaluate(b => b === document.activeElement), true);
  await receipt.locator("summary").click();
  assert.match(await receipt.innerText(), /Asia\/Manila/);
  assert.match(await receipt.innerText(), /TPF204-T5\.pdf/);
  assert.equal(await receipt.getByRole("listitem").count(), 1);
  assert.equal(await receipt.locator(".copy-stale").count(), 0);
  const stored = await page.evaluate(() => JSON.stringify(Object.entries(localStorage).filter(([key]) => key.startsWith("trippanel.copy."))));
  assert.equal(JSON.parse(stored).length, 1);
  for (const item of ["Alex", "TPF204", "Cebú", "Coron", flight, view.me, view.id]) assert.ok(!stored.includes(item));
  assert.ok(!(await context.cookies()).some(cookie => cookie.name === "tp_copy"));
  await fits();
  await page.reload();
  await receipt.waitFor();
  await context.setOffline(true);
  await button("Guardar copia").click();
  await dialog.locator("[data-copy-summary] summary").click();
  assert.match(await dialog.innerText(), /TPF204-T5\.pdf/);
  assert.equal(await dialog.locator(".offline-form").count(), 0);
  await page.keyboard.press("Escape");
  await context.setOffline(false);
  const revision = await page.request.post(api + "/documents", {data:{
    booking:flight, travelers:[], requestId:"replacement", name:"TPF204-T5.pdf", file:pdf.toString("base64"),
    replace:(await updated.json()).id, version:1,
  }});
  assert.ok(revision.ok(), await revision.text());
  await page.reload();
  await receipt.locator(".copy-stale").waitFor();
  assert.doesNotMatch(await receipt.innerText(), /TPF204/);
  await button("Actualizar copia").click();
  assert.equal(await dialog.locator("input[name=doc]:checked").count(), 0);
  const [fresh] = await Promise.all([page.waitForEvent("download"), generate.click()]);
  assert.equal(await fresh.failure(), null);
  await dialog.locator("[data-copy-summary] .copy-stale").waitFor({state:"detached"});
  await page.keyboard.press("Escape");
  await receipt.getByText(tr("Billetes incluidos · {n}").replace("{n}", "0")).waitFor();
  await page.route("**/api/session", route => route.abort("internetdisconnected"), {times:1});
  await page.reload();
  await button("Volver a intentar").click();
  await button("Volver a Hoy").waitFor();
  const added = await page.request.post(api + "/documents", {data:{
    booking:flight, travelers:[], requestId:"qr", name:"QR.png", file:qr.toString("base64"),
  }});
  assert.ok(added.ok(), await added.text());
  const qrId = (await added.json()).id;
  const bundle = await page.request.get(api + "/offline.zip?doc=" + flight + "&doc=" + qrId);
  assert.ok(bundle.ok(), bundle.statusText());
  const qrFolder = folder + "-qr";
  await writeFile(qrFolder + ".zip", await bundle.body());
  execFileSync("unzip", ["-q", qrFolder + ".zip", "-d", qrFolder]);
  assert.deepEqual(await readFile(path.join(qrFolder, "adjuntos/0002.png")), qr);
  await context.close();
  const offline = await browser.newContext({viewport:{width:320,height:740},serviceWorkers:"block"});
  const requests = [];
  await offline.route(/^https?:/, route => {
    requests.push(route.request().url());
    return route.abort("internetdisconnected");
  });
  const copy = await offline.newPage();
  copy.on("pageerror", e => failures.push(e.message));
  await copy.clock.install({time:new Date("2027-02-06T13:00:00+08:00")});
  await copy.goto(pathToFileURL(name).href);
  const panel = copy.locator("#offline-next");
  assert.match(await panel.innerText(), /16:40/);
  assert.match(await panel.innerText(), /T4/);
  await panel.getByRole("link").click();
  assert.ok(copy.url().endsWith("#adjuntos-" + flight));
  await fits(copy);
  await copy.goto(itinerary);
  assert.match(await panel.innerText(), /T5/);
  assert.match(await panel.innerText(), /3 h 40 min/);
  const previous = panel.getByRole("link");
  assert.match(await previous.innerText(), lang === "en" ? /before the change/ : /anterior al cambio/);
  assert.equal(await previous.getAttribute("href"), "adjuntos/0001.pdf");
  // El QR vigente tiene prioridad sobre el PDF de la terminal anterior, también sin red.
  await copy.goto(pathToFileURL(path.join(qrFolder, savedName)).href);
  const active = panel.getByRole("link");
  assert.equal(await active.getAttribute("href"), "adjuntos/0002.png");
  await active.click();
  await copy.locator("img").waitFor();
  assert.equal(await copy.locator("img").evaluate(img => img.naturalWidth), 145);
  // Los visores de archivos que no admiten scripts necesitan una ruta legible.
  const basic = await browser.newPage({javaScriptEnabled:false, viewport:{width:320, height:740}});
  await basic.route(/^https?:/, route => {
    requests.push(route.request().url());
    return route.abort();
  });
  await basic.goto(itinerary);
  await basic.getByText("adjuntos/0001.pdf", {exact:true}).waitFor();
  assert.equal(await basic.locator('a[href^="adjuntos/"]').count(), 0);
  assert.match(await basic.locator("main").innerText(), lang === "en" ? /adjuntos folder/ : /carpeta adjuntos/);
  assert.match(await basic.locator("main").innerText(), /Asia\/Manila/);
  assert.equal(await basic.locator("#offline-next").isVisible(), false);
  await basic.close();
  assert.deepEqual(requests, []);
  assert.deepEqual(failures, []);
  await offline.close();
  console.log(lang, "· 320 px · 150 ms extra por petición API · portada", loaded, "ms · modo aeropuerto", elapsed,
    "ms · 2 pulsaciones hasta el PDF · QR vigente y copia sin peticiones de red.");
}

(async () => {
  const browser = await (process.env.TRIPPANEL_AIRPORT_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    for (const lang of ["es", "en"]) {
      await checkAudience(browser, lang);
      await run(browser, lang);
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
