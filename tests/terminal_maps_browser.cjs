const assert = require("node:assert/strict");
const { writeFile } = require("node:fs/promises");
const { join } = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

async function run(base, directory) {
  const browser = await chromium.launch();
  try {
    const mobile = { viewport: { width: 360, height: 780 }, isMobile: true };
    const page = await browser.newPage(mobile);
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    const surprises = [];
    let geometryRequests = 0;
    await page.route("**/terminal-geometry.js", route => {
      geometryRequests++;
      return geometryRequests === 1 ? route.abort() : route.continue();
    });
    function observe(p, offline = false) {
      p.on("pageerror", e => surprises.push(e.message));
      p.on("request", req => {
        if (/^https?:/.test(req.url()) && (offline || new URL(req.url()).origin !== base)) surprises.push(req.url());
      });
    }
    observe(page);
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    const root = base + "/api/trips/" + new URL(page.url()).searchParams.get("viaje");
    const response = await page.request.post(root + "/bookings", { data: {
      kind: "flight", from: "Manila (MNL)", to: "Tokio (NRT)", travelers: ["alex"],
      date: "2027-02-07", depart: "11:00", departureTerminal: "Terminal 3", flightNumber: "TP490",
    } });
    assert.ok(response.ok(), await response.text());
    await page.reload();
    await button("Viaje").click();
    async function openReservation(query) {
      await button("Reservas y billetes").click();
      await dialog.getByRole("searchbox").fill(query);
      await dialog.getByRole("button", { name: "Ver reserva", exact: true }).click();
    }
    await openReservation("FICT-A7");
    const departure = dialog.locator(".terminal-plan").filter({ hasText: "Plano de salida" });
    assert.equal(geometryRequests, 0);
    await departure.locator("summary").click();
    await departure.getByText(/Vuelve a abrirlo para reintentar/).waitFor();
    await departure.locator("summary").click();
    await departure.locator("summary").click();
    await departure.getByRole("img", { name: /Mactán-Cebú/ }).waitFor();
    assert.equal(await departure.locator("polygon").count(), 3);
    assert.match(await departure.getByRole("link", { name: /Living Map/ }).getAttribute("href"), /^https:\/\/protocxmactancebuairport\./);
    await departure.getByLabel("Vista del plano").selectOption("T2:0");
    await departure.getByRole("img", { name: /T2 · planta 0/ }).waitFor();
    await departure.getByText(/A = Aseo accesible en silla de ruedas/).waitFor();
    await departure.getByText(/i = Información/).waitFor();
    await dialog.getByText("Plano de llegada · Busuanga · Corón (USU)", { exact: true }).click();
    await dialog.getByRole("img", { name: /Busuanga/ }).waitFor();
    assert.equal(geometryRequests, 2);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await button("Cerrar").click();
    await openReservation("TP490");
    assert.equal(await dialog.locator(".terminal-plan").count(), 1);
    await dialog.locator(".terminal-plan summary").click();
    await dialog.getByRole("img", { name: /Ninoy Aquino/ }).waitFor();
    assert.equal(await dialog.locator('.terminal-plan polygon[fill="#a9d5b1"]').count(), 1);
    await dialog.getByRole("link", { name: /T3 · ANA/ }).waitFor();
    await button("Cerrar").click();

    const mapFile = join(directory, "terminales.html");
    const offline = await page.request.get(root + "/offline?map=1");
    assert.ok(offline.ok());
    await writeFile(mapFile, await offline.body());
    const context = await browser.newContext({ ...mobile, offline: true });
    const file = await context.newPage();
    observe(file, true);
    await file.goto(pathToFileURL(mapFile).href);
    assert.equal(await file.locator(".terminal-plan").count(), 3);
    const plan = file.locator(".terminal-plan").filter({ hasText: "Manila · Ninoy Aquino" });
    await plan.locator("summary").click();
    await plan.getByRole("img", { name: /T1, T2, T3/ }).waitFor();
    assert.equal(await plan.locator("polygon").count(), 5);
    await plan.getByLabel("Vista del plano").selectOption("T3:2");
    await plan.getByRole("img", { name: /T3 · planta 2/ }).waitFor();
    await plan.getByText(/A = Aseo accesible en silla de ruedas/).waitFor();
    assert.ok(await file.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const excluded = await page.request.get(root + "/offline");
    assert.ok(excluded.ok());
    assert.ok(!(await excluded.text()).includes("data-flight-plans"));
    const share = (await (await page.request.post(root + "/share", { data: {} })).json()).share;
    assert.ok(!(await (await page.request.get(base + "/s/" + share)).text()).includes("data-flight-plans"));
    const corrected = await page.request.post(root + "/bookings/flight-a/place", { data: {
      slot: "from", lat: null, lon: null, version: 0,
    } });
    assert.ok(corrected.ok());
    await page.reload();
    await button("Viaje").click();
    await openReservation("FICT-A7");
    assert.equal(await dialog.locator(".terminal-plan").count(), 1);
    await dialog.getByText("Plano de llegada · Busuanga · Corón (USU)", { exact: true }).waitFor();
    assert.deepEqual(surprises, []);
    console.log("Planos de salida y llegada, terminal del billete, permisos y copia sin red verificados.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2], process.argv[3]).catch(e => { console.error(e); process.exitCode = 1; });
