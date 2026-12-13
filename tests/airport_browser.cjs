const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { writeFile, readFile, readdir } = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const english = require("../web/i18n-en.js");
const base = process.argv[2], directory = process.argv[3];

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
  execFileSync(process.argv[4] || "python3", ["-m", "zipfile", "-e", folder + ".zip", folder]);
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
  assert.equal(await links.first().innerText(), "TPF204-T5.pdf");
  assert.equal(await links.last().innerText(), tr("Abrir billete anterior"));
  await page.route("**/api/session", route => route.abort("internetdisconnected"), {times:1});
  await page.reload();
  await button("Volver a intentar").click();
  await button("Volver a Hoy").waitFor();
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
    "ms · 2 pulsaciones hasta el PDF · copia sin peticiones de red.");
}

(async () => {
  const browser = await (process.env.TRIPPANEL_AIRPORT_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    for (const lang of ["es", "en"]) await run(browser, lang);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
