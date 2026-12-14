const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium, webkit } = require("playwright");
const scenario = require("../fixtures/replay-viaje.json");

const fixtures = path.join(__dirname, "../fixtures");
const mobile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
const button = (page, name) => page.getByRole("button", { name, exact: true });
const nameOf = id => id[0].toUpperCase() + id.slice(1);

async function disconnectedContext(browser, engine, base) {
  if (engine === "chromium") return browser.newContext({ ...mobile, offline: true });
  // WebKit's offline emulation also rejects file URLs. Deny HTTP(S) at the context boundary.
  const context = await browser.newContext({ ...mobile, serviceWorkers: "block" });
  const blocked = [];
  await context.route(/^https?:/, route => {
    blocked.push(route.request().url());
    return route.abort("internetdisconnected");
  });
  const control = await context.newPage();
  await assert.rejects(control.goto(base + "/healthz"));
  assert.deepEqual(blocked, [base + "/healthz"]);
  await control.close();
  return context;
}

async function openTicket(file, ticket, engine, step) {
  if (engine === "webkit") {
    await step(file.goto(pathToFileURL(ticket).href));
    assert.equal(await file.evaluate(() => document.contentType), "application/pdf");
    // The headless WebKit snapshot omits the PDF plug-in. Render the downloaded file with macOS.
    const png = path.join(path.dirname(ticket), "primera-pagina.png");
    execFileSync("sips", ["-s", "format", "png", ticket, "--out", png]);
    const text = execFileSync("tesseract", [png, "stdout"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    assert.match(text, /DOC-FERRY-28/);
    return;
  }
  const viewer = file.waitForEvent("framenavigated", frame => frame.url().startsWith("chrome-extension://"));
  await step(file.goto(pathToFileURL(ticket).href));
  await (await viewer).waitForFunction(() => {
    const pdf = document.querySelector("pdf-viewer");
    return pdf?.loadState_ === "success" && pdf.documentDimensions?.pageDimensions?.length > 0;
  });
}

async function post(page, url, data = {}, headers = {}) {
  const result = await page.request.post(url, { data, headers });
  assert.equal(result.status(), 200, url);
  return result.json();
}

async function measure(task, unit, run) {
  let count = 0;
  const start = performance.now();
  const step = action => { count += 1; return action; };
  await run(step);
  console.log(task + " | " + count + " " + unit + " | " + Math.round(performance.now() - start) + " ms");
}

async function recordBooking(page, booking) {
  const dialog = page.getByRole("dialog");
  const values = { date: scenario.date, ...booking, locator: booking.private?.locator };
  await measure(booking.id + " · " + booking.source, "acciones", async step => {
    await step(button(page, "Añadir reserva").click());
    if (booking.source === "pdf") {
      await step(button(dialog, "Importar reservas").click());
      await step(dialog.locator("input[type=file]").setInputFiles(path.join(fixtures, booking.private.attachment)));
      await step(button(dialog, "Preparar importación").click());
      await dialog.getByText("Fuente del documento", { exact: true }).waitFor();
    }
    const kind = dialog.getByLabel("Tipo de reserva");
    if (await kind.inputValue() !== booking.kind) await step(kind.selectOption(booking.kind));
    for (const field of ["date", "from", "to", "depart", "arrive", "flightNumber", "bagDropCloses", "location",
                         "checkIn", "provider", "locator"]) {
      if (!values[field]) continue;
      const input = dialog.locator('[name="' + field + '"]');
      if (await input.inputValue() !== values[field]) {
        const details = input.locator("xpath=ancestor::details[1]");
        if (await details.count() && await details.getAttribute("open") === null) {
          await step(details.locator(":scope > summary").click());
        }
        await step(input.fill(values[field]));
      }
    }
    for (const { id } of scenario.members) {
      const box = dialog.getByRole("checkbox", { name: nameOf(id), exact: true });
      const selected = booking.travelers.includes(id);
      if (await box.isChecked() !== selected) await step(box.setChecked(selected));
    }
    await step(button(dialog, booking.source === "pdf" ? "Confirmar y guardar reserva" : "Guardar reserva").click());
    try {
      await dialog.waitFor({ state: "hidden" });
    } catch (error) {
      const problem = await dialog.locator(".error").textContent();
      throw new Error(booking.id + ": " + (problem || "el formulario sigue abierto"), { cause: error });
    }
  });
}

async function run(base, directory, binary) {
  const engine = process.env.TRIPPANEL_ACCEPTANCE_BROWSER || "chromium";
  assert.ok(engine === "chromium" || (engine === "webkit" && process.platform === "darwin"),
    "El recorrido admite chromium o webkit en macOS para el renderizado nativo del PDF.");
  const browser = engine === "webkit" ? await webkit.launch() : await chromium.launch({ channel: "chromium" });
  try {
    const people = {};
    for (const { id } of scenario.members) {
      const context = await browser.newContext(mobile);
      people[id] = await context.newPage();
      await post(people[id], base + "/api/session");
    }
    const { alex, sam, noa } = people;
    const trip = (await post(alex, base + "/api/trips", {
      title: scenario.title, timezone: scenario.timezone, date: scenario.date, name: "Alex",
    })).id;
    const api = base + "/api/trips/" + trip;
    const view = async page => {
      const response = await page.request.get(api);
      assert.equal(response.status(), 200);
      return response.json();
    };
    const ids = { alex: (await view(alex)).me };
    for (const { id, role } of scenario.members.filter(m => m.id !== "alex")) {
      const invitation = await post(alex, api + "/invite", { name: nameOf(id), role });
      await post(people[id], base + "/api/join", invitation);
      ids[id] = (await view(people[id])).me;
    }
    const tripUrl = base + "/?viaje=" + trip;
    const token = (await post(alex, api + "/credentials", { label: "Aceptación", scopes: ["contribute"] })).token;
    const reservations = {};
    for (const booking of scenario.bookings) {
      const page = people[booking.contributor];
      await page.goto(tripUrl);
      await button(page, "Añadir reserva").waitFor();
      if (booking.source === "assistant") {
        const { kind, provider, from, to, depart, flightNumber, bagDropCloses } = booking;
        const pdf = await readFile(path.join(fixtures, booking.private.attachment));
        const args = { kind, provider, from, to, depart, flightNumber, bagDropCloses, date: scenario.date,
          travelers: booking.travelers.map(id => ids[id]), locator: booking.private.locator, note: booking.private.note,
          pdf: pdf.toString("base64"), requestId: "aceptacion-vuelo" };
        await measure(booking.id + " · MCP", "llamada MCP", async step => {
          const rpc = await step(post(page, base + "/mcp",
            { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_booking", arguments: args } },
            { Authorization: "Bearer " + token, Accept: "application/json, text/event-stream" }));
          assert.ok(rpc.result?.structuredContent?.id);
        });
      } else {
        await recordBooking(page, booking);
      }
      const created = (await view(page)).bookings.filter(b => b.kind === booking.kind && b.contributor === ids[booking.contributor]);
      assert.equal(created.length, 1);
      const [saved] = created;
      assert.equal(saved.source, booking.source);
      assert.deepEqual(saved.travelers.toSorted(), booking.travelers.map(id => ids[id]).sort());
      for (const field of ["from", "to", "depart", "arrive", "flightNumber", "bagDropCloses", "location", "checkIn", "provider"]) {
        if (booking[field]) assert.equal(saved[field], booking[field]);
      }
      if (booking.private?.locator) assert.equal(saved.private.locator, booking.private.locator);
      if (booking.private?.attachment) {
        const ticket = await page.request.get(api + "/documents/" + saved.id);
        assert.deepEqual(await ticket.body(), await readFile(path.join(fixtures, booking.private.attachment)));
      }
      reservations[booking.id] = saved.id;
    }
    assert.equal((await view(noa)).bookings.length, scenario.bookings.length);

    const share = (await post(alex, api + "/share")).share;
    const calendarUrl = base + "/s/" + share + "/calendar.ics";
    async function publicCalendar() {
      const response = await noa.request.get(calendarUrl);
      assert.equal(response.status(), 200);
      return (await response.text()).replace(/\r\n /g, "");
    }
    const events = calendar => calendar.split("BEGIN:VEVENT").slice(1);
    function flightEvent(calendar, booking) {
      const uid = "UID:" + trip + "." + reservations[booking] + "@trippanel";
      const matching = events(calendar).filter(event => event.includes(uid));
      assert.equal(matching.length, 1);
      return matching[0].split("END:VEVENT")[0];
    }
    const initial = await publicCalendar();
    for (const id of ["flight-a", "flight-b"]) assert.match(flightEvent(initial, id), /DTSTART:20270206T074000Z/);
    const address = (await post(alex, api + "/mail/address", { enabled: true })).address;
    const deliver = id => {
      const source = scenario.messages.find(message => message.id === id);
      const options = source.from === scenario.messages[0].from ? ["--verified-sender", source.from] : [];
      const input = require("node:fs").readFileSync(path.join(fixtures, id + ".eml"), "utf8")
        .replace("test@replay.example", address);
      execFileSync(binary, ["inbound", "--db", path.join(directory, "trip.db"), "--recipient", address, ...options], {input});
    };
    for (const { id } of scenario.messages.slice(0, 3)) {
      deliver(id);
      assert.equal(await publicCalendar(), initial);
    }
    const proposal = (await view(alex)).changes.find(c => c.kind === "proposal");
    assert.ok(proposal);
    await Promise.all([alex, sam].map(page => post(page, api + "/changes/" + proposal.id + "/approve")));
    deliver("m03");
    deliver("m04");
    const final = await view(alex);
    assert.equal(final.bookings.length, scenario.bookings.length);
    assert.equal(final.changes.filter(c => c.status === "applied").length, 1);
    assert.deepEqual(final.changes.map(c => c.kind).sort(), ["conflict", "duplicate", "offer", "proposal"]);
    const flight = final.bookings.find(b => b.id === reservations["flight-a"]);
    assert.deepEqual([flight.flightNumber, flight.depart, flight.bagDropCloses, flight.revision],
                     ["TPF202", "13:00", "12:15", 1]);
    for (const { id } of scenario.members) {
      assert.deepEqual((await view(people[id])).notices, flight.travelers.includes(ids[id]) ? [proposal.id] : []);
    }
    const calendar = await publicCalendar();
    assert.match(flightEvent(calendar, "flight-a"), /DTSTART:20270206T050000Z/);
    assert.equal(flightEvent(calendar, "flight-b"), flightEvent(initial, "flight-b"));
    assert.doesNotMatch(calendar, /FICT-A7|FICT-B9|NOTA-LILA|\/documents\//);
    assert.equal((await noa.request.get(api + "/documents/" + reservations["ferry-a"])).status(), 404);

    await sam.goto(tripUrl);
    await button(sam, "Viaje").waitFor();
    const dialog = sam.getByRole("dialog");
    await measure("Sam · consultar su vuelo por localizador", "acciones", async step => {
      await step(button(sam, "Viaje").click());
      await step(button(sam, "Reservas y billetes").click());
      await step(dialog.getByRole("searchbox").fill("FICT-A7"));
      const row = dialog.getByRole("listitem");
      await row.getByText(/TPF202/).waitFor();
      assert.match(await row.innerText(), /13:00/);
    });
    await button(dialog, "Cerrar").click();
    await button(sam, "Guardar copia").click();
    await dialog.getByRole("checkbox", { name: /Tagbilaran/ }).check();
    await dialog.getByRole("status").getByText(/Billetes seleccionados · 1 de/).waitFor();
    await dialog.getByText("Opciones de la copia y otros formatos", { exact: true }).click();
    const copy = path.join(directory, "aceptacion-filipinas.html");
    const ready = sam.waitForEvent("download");
    await button(dialog, "Descargar copia HTML").click();
    await (await ready).saveAs(copy);
    const folder = sam.waitForEvent("download");
    await button(dialog, "Guardar agenda y billetes (ZIP)").click();
    const download = await folder;
    assert.match(download.suggestedFilename(), /^viaje-sin-conexion-\d{8}-\d{6}Z\.zip$/);
    const archive = path.join(directory, download.suggestedFilename());
    await download.saveAs(archive);
    const extracted = path.join(directory, "carpeta-viaje");
    execFileSync("unzip", ["-q", archive, "-d", extracted]);
    await sam.context().close();

    const offline = await disconnectedContext(browser, engine, base);
    const file = await offline.newPage();
    const requests = [];
    offline.on("request", r => { if (/^https?:/.test(r.url())) requests.push(r.url()); });
    const expected = await readFile(path.join(fixtures, "billete-ferry.pdf"));
    await file.goto(pathToFileURL(path.join(extracted, "viaje.html")).href);
    const original = file.getByRole("link", { name: "adjuntos/0001.pdf" });
    assert.equal(await original.getAttribute("href"), "adjuntos/0001.pdf");
    assert.deepEqual(await readFile(path.join(extracted, "adjuntos/0001.pdf")), expected);
    await measure("Sam · abrir el billete de ferry sin red", "acciones", async step => {
      await step(file.goto(pathToFileURL(copy).href));
      await file.getByText(/Actualizado el .*Asia\/Manila/).waitFor();
      assert.match(await file.locator("main").innerText(), /13:00/);
      const downloaded = file.waitForEvent("download");
      await step(file.getByRole("link", { name: "Guardar billete PDF" }).click());
      const ticket = path.join(directory, "ferry-sin-red.pdf");
      await (await downloaded).saveAs(ticket);
      assert.deepEqual(await readFile(ticket), expected);
      await openTicket(file, ticket, engine, step);
    });
    assert.deepEqual(requests, []);
  } finally {
    await browser.close();
  }
}

run(...process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
