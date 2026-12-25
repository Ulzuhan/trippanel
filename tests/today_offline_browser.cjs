const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");

async function post(context, url, data = {}) {
  const response = await context.request.post(url, { data });
  assert.equal(response.status(), 200, await response.text());
  return response.json();
}

async function check(base) {
  const engine = process.env.TRIPPANEL_TODAY_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const organizer = await browser.newContext();
    const mobile = await browser.newContext({ viewport: { width: 360, height: 800 }, timezoneId: "America/Los_Angeles" });
    await post(organizer, base + "/api/session");
    const { id } = await post(organizer, base + "/api/trips", {
      title: "Ferry de medianoche", name: "Alex", date: "2027-02-06", timezone: "Asia/Manila",
    });
    const trip = base + "/api/trips/" + id;
    const invite = await post(organizer, trip + "/invite", { name: "Sam", role: "contributor" });
    await post(mobile, base + "/api/session");
    await post(mobile, base + "/api/join", { token: invite.token });
    const { me } = await (await mobile.request.get(trip)).json();
    const ferry = await post(organizer, trip + "/bookings", {
      kind: "ferry", date: "2027-02-06", from: "Cebú", to: "Mactán", depart: "23:59",
      arrive: "00:10", arriveDate: "2027-02-07", travelers: [me],
    });
    const page = await mobile.newPage();
    page.setDefaultTimeout(6000);
    await page.clock.install({ time: new Date("2027-02-06T23:58:00+08:00") });
    await page.goto(base + "/?viaje=" + id);
    const ticket = page.locator("article.ticket");
    const status = page.locator(".today-clock");
    await ticket.getByText("23:59", { exact: true }).waitFor();
    await status.getByText(/Hora local 23:58/).waitFor();

    await mobile.setOffline(true);
    await status.getByText(/Sin conexión/).waitFor();
    const requests = [];
    page.on("request", request => requests.push(request.url()));
    const details = ticket.getByRole("button", { name: "Ver reserva" });
    await details.focus();
    await page.clock.fastForward(60000);
    await status.getByText(/Hora local 23:59/).waitFor();
    assert.equal(await details.evaluate(button => button === document.activeElement), true);
    await page.clock.fastForward(2 * 60000);
    await ticket.getByText("00:10", { exact: true }).waitFor();
    assert.match(await status.innerText(), /Hora local 00:01/);
    assert.match(await status.innerText(), /6 feb.*2027.*23:58/);

    await post(organizer, trip + "/proposals", {
      booking: ferry.id, time: "23:59", arrive: "00:30", reason: "Aviso del muelle",
    });
    const { changes: [change] } = await (await organizer.request.get(trip)).json();
    await post(organizer, trip + "/changes/" + change.id + "/approve");
    await details.click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Cebú", { exact: false }).first().waitFor();
    await page.clock.fastForward(10 * 60000);
    assert.equal(await dialog.isVisible(), true);
    await dialog.getByRole("button", { name: "Cerrar", exact: true }).click();
    await page.getByRole("heading", { name: "Sin tramos próximos" }).waitFor();
    assert.deepEqual(requests, []);
    await mobile.setOffline(false);
    await ticket.getByText("00:30", { exact: true }).waitFor();
    assert.doesNotMatch(await status.innerText(), /Sin conexión/);
    assert.match(await status.innerText(), /7 feb.*2027.*00:11/);
    await page.close();
    await verifyClockTransitions(organizer, base);
    await verifyNoticesAndNavigation(organizer, base);
    await verifyEarlyDeadline(organizer, base);
    await verifyConnectionTickets(organizer, base);
    console.log("Hoy · reloj de Manila, llegada tras medianoche sin red y nueva hora confirmada al reconectar.");
  } finally {
    await browser.close();
  }
}

async function verifyConnectionTickets(context, base) {
  const date = "2027-02-06";
  const { id } = await post(context, base + "/api/trips", {
    title: "Conexiones", name: "Alex", date, timezone: "Europe/Madrid",
  });
  const trip = base + "/api/trips/" + id;
  const { me } = await (await context.request.get(trip)).json();
  const leg = { kind: "train", date, travelers: [me] };
  await post(context, trip + "/bookings", {
    ...leg, from: "A", to: "B", depart: "08:00", arrive: "09:00",
    additionalLegs: [{ ...leg, from: "B", to: "C", depart: "09:25", arrive: "11:00" }],
  });
  await post(context, trip + "/bookings", {
    ...leg, from: "C", to: "D", depart: "11:30", arrive: "12:45",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.clock.install({ time: new Date("2027-02-06T09:12:00+01:00") });
  for (const [lang, action, grouped, separate, guidance] of [
    ["es", "Ver reserva", /en un mismo billete/, /en reservas distintas/, /Pregunta al operador/],
    ["en", "View booking", /under the same ticket/, /as separate bookings/, /Ask the operator/],
  ]) {
    await page.goto(base + "/?lang=" + lang + "&viaje=" + id);
    await page.locator("article.ticket").getByRole("button", { name: action }).click();
    const dialog = page.getByRole("dialog");
    const connections = dialog.locator("section.notice").filter({ hasText: guidance });
    await connections.first().locator("summary").click();
    await connections.last().locator("summary").click();
    await connections.first().getByText(grouped).waitFor();
    await connections.last().getByText(separate).waitFor();
    assert.equal(await connections.count(), 2);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  await page.close();
}

async function verifyEarlyDeadline(context, base) {
  const { id } = await post(context, base + "/api/trips", {
    title: "Vuelo de madrugada", name: "Alex", date: "2027-02-06", timezone: "Europe/Madrid",
  });
  const trip = base + "/api/trips/" + id;
  const { me } = await (await context.request.get(trip)).json();
  await post(context, trip + "/bookings", {
    kind: "train", date: "2027-02-06", from: "Sevilla", to: "Madrid", depart: "21:00",
    arrive: "23:40", travelers: [me],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6500);
  await page.setViewportSize({ width: 320, height: 720 });
  await page.clock.install({ time: new Date("2027-02-06T23:15:00+01:00") });
  await page.goto(base + "/?viaje=" + id);
  const dialog = page.getByRole("dialog");
  const button = name => page.getByRole("button", { name, exact: true });
  const fill = (name, value) => dialog.getByLabel(name, { exact: true }).fill(value);
  await button("Añadir reserva").click();
  await dialog.getByLabel("Tipo de reserva", { exact: true }).selectOption("stay");
  await fill("Lugar de estancia", "Casa sin horario");
  await fill("Fecha", "2027-02-06");
  assert.equal(await dialog.getByLabel("Hora de entrada", { exact: true }).evaluate(el => el.required), false);
  await button("Guardar reserva").click();
  await dialog.waitFor({ state: "hidden" });
  await page.locator(".row").filter({ hasText: "Casa sin horario" }).getByText(/Hora pendiente/).waitFor();
  await button("Añadir reserva").click();
  await fill("Origen", "Madrid");
  await fill("Destino", "Roma");
  await fill("Número de vuelo", "TP123");
  await button("Convertir horas del billete").click();
  await fill("Fecha local de salida", "2027-02-07");
  await fill("Hora local de salida", "07:15");
  await fill("Zona horaria de salida", "Asia/Manila");
  await fill("Hora local de cierre de equipaje", "06:25");
  await button("Ver horas en la agenda").click();
  await dialog.getByText(/6 feb 2027 · 23:25/).waitFor();
  await button("Aplicar a la reserva").click();
  assert.equal(await dialog.getByLabel("Fecha del cierre si es el día anterior").inputValue(), "2027-02-06");
  await fill("Fecha del cierre si es el día anterior", "");
  await button("Guardar reserva").click();
  await dialog.getByRole("button", { name: /Si cierra el día anterior, indica la fecha/ }).click();
  const cutoffDay = dialog.getByLabel("Fecha del cierre si es el día anterior");
  assert.equal(await cutoffDay.evaluate(input => input === document.activeElement), true);
  await cutoffDay.fill("2027-02-06");
  await button("Guardar reserva").click();
  await dialog.waitFor({ state: "hidden" });
  const day = page.locator("#plan-day");
  await day.selectOption("2027-02-06");
  await page.locator(".plan-gap").getByText(/Llegas 15 min después del cierre/).waitFor();
  await page.locator(".row").filter({ hasText: "Madrid → Roma" }).getByText("23:25").waitFor();
  await button("Hoy").click();
  const ticket = page.locator("article.ticket");
  await ticket.getByText("Cierre de equipaje", { exact: true }).waitFor();
  assert.equal(await ticket.locator("time.time").getAttribute("datetime"), "2027-02-06T23:25");
  await ticket.locator('time[datetime="2027-02-07T00:15"]').waitFor();
  await ticket.getByRole("button", { name: "Ver reserva" }).click();
  await dialog.getByText(/6 feb 2027 · 23:25/).waitFor();
  await dialog.getByText(/Llegas 15 min después del cierre/).waitFor();
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button("Cerrar").click();
  await page.goto(base + "/?lang=en&viaje=" + id);
  await page.locator(".rail-gap").getByText(/You arrive 15 min after bag drop closes/).waitFor();
  await ticket.getByText("Bag drop closes", { exact: true }).waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.close();
}

async function verifyClockTransitions(context, base) {
  for (const [day, before, hours] of [
    ["2027-03-28", "2027-03-28T01:30:00+01:00", 1],
    ["2027-10-31", "2027-10-31T01:30:00+02:00", 3],
  ]) {
    const page = await context.newPage();
    await page.setViewportSize({ width: 320, height: 700 });
    page.setDefaultTimeout(6000);
    const { id } = await post(context, base + "/api/trips", {
      title: "Cruce horario", name: "Alex", date: "2027-01-01", timezone: "Europe/Madrid",
    });
    const trip = base + "/api/trips/" + id;
    const { me } = await (await context.request.get(trip)).json();
    await post(context, trip + "/bookings", {
      kind: "flight", date: day, from: "Madrid", to: "París", depart: "04:15",
      arrive: "05:45", bagDropCloses: "03:30", travelers: [me], flightNumber: "TP123",
    });
    await page.clock.install({ time: new Date(before) });
    await page.goto(base + "/?viaje=" + id);
    const ticket = page.locator("article.ticket");
    await ticket.getByText("Cierre de equipaje", { exact: true }).waitFor();
    await ticket.getByText(`En ${hours} h 00`, { exact: true }).waitFor();
    await ticket.getByText("04:15", { exact: true }).waitFor();
    await ticket.getByText("05:45", { exact: true }).waitFor();
    assert.match(await page.locator(".intro .meta").textContent(), new RegExp(`\\b${Number(day.slice(-2))}\\b`));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const details = ticket.getByRole("button", { name: "Ver reserva" });
    await details.focus();
    await page.clock.runFor(60000);
    await page.locator(".today-clock").getByText(/Hora local 01:31/).waitFor();
    assert.equal(await details.evaluate(el => el === document.activeElement), true);

    await post(context, trip + "/bookings", {
      kind: "transfer", date: day, from: "Centro", to: "Aeropuerto", travelers: [me],
    });
    await page.clock.runFor(60000);
    await page.locator('.tp-day button[data-action="detail"]').getByText("Centro → Aeropuerto", { exact: true }).waitFor();
    assert.equal(await details.evaluate(el => el === document.activeElement), true);
    await details.press("Enter");
    await page.getByRole("dialog").waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    await details.and(page.locator(":focus")).waitFor();
    await page.getByRole("button", { name: "Viaje", exact: true }).click();
    assert.match(await page.locator(".intro .meta").innerText(), /\b1 ene.*2027/);
    await page.close();
  }
}

async function verifyNoticesAndNavigation(context, base) {
  const { id } = await post(context, base + "/api/trips", {
    title: "Avisos y agenda", name: "Alex", date: "2027-02-06", timezone: "Asia/Manila",
  });
  const trip = base + "/api/trips/" + id;
  const view = async () => (await context.request.get(trip)).json();
  const { me } = await view();
  const stay = await post(context, trip + "/bookings", {
    kind: "stay", location: "Alojamiento terminado", date: "2027-02-06", checkOutDate: "2027-02-07",
    checkIn: "12:00", travelers: [me],
  });
  const ferry = await post(context, trip + "/bookings", {
    kind: "ferry", from: "Muelle", to: "Isla", date: "2027-02-09", depart: "09:00", travelers: [me],
  });
  const change = async (booking, time, approve = true) => {
    await post(context, trip + "/proposals", { booking, time, reason: "Aviso de prueba" });
    const pending = (await view()).changes.find(c => c.booking === booking && c.status === "pending");
    if (approve) await post(context, trip + "/changes/" + pending.id + "/approve");
  };
  await change(stay.id, "13:00");
  await change(stay.id, "13:30", false);
  await change(ferry.id, "10:00");
  await change(ferry.id, "11:00");
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  page.setDefaultTimeout(6000);
  await page.clock.install({ time: new Date("2027-02-09T07:00:00+08:00") });
  await page.goto(base + "/?viaje=" + id);
  const latest = page.locator(".today-change");
  await latest.getByText("Salida 10:00 → 11:00").waitFor();
  assert.equal(await latest.count(), 1);
  assert.doesNotMatch(await page.locator("main").innerText(), /Alojamiento terminado|09:00 → 10:00/);
  const tab = name => page.getByRole("button", { name, exact: true });
  await tab("Viaje").press("Enter");
  const day = page.locator("#plan-day");
  await day.selectOption("2027-02-09");
  const group = tab("Todo el grupo");
  await group.press("Enter");
  assert.equal(await group.getAttribute("aria-pressed"), "true");
  assert.ok(await group.evaluate(el => el === document.activeElement));
  await day.focus();
  await page.clock.runFor(60000);
  assert.ok(await day.evaluate(el => el === document.activeElement));
  await post(context, trip + "/bookings", {
    kind: "transfer", from: "Terminal", to: "Hotel", date: "2027-02-09", travelers: [me],
  });
  await page.clock.runFor(60000);
  await page.getByRole("heading", { name: "Terminal → Hotel" }).waitFor();
  assert.ok(await day.evaluate(el => el === document.activeElement));
  await tab("Cambios").press("Enter");
  await page.getByRole("heading", { name: "Cambios por revisar" }).waitFor();
  const importSchedule = tab("Aplicar horario de una copia sin conexión");
  await importSchedule.focus();
  await page.clock.runFor(60000);
  assert.ok(await importSchedule.evaluate(el => el === document.activeElement));
  await change(ferry.id, "12:00", false);
  await page.clock.runFor(60000);
  await page.getByRole("button", { name: "Aprobar cambio", exact: true }).nth(1).waitFor();
  assert.ok(await importSchedule.evaluate(el => el === document.activeElement));
  await page.goBack();
  assert.equal(await day.inputValue(), "2027-02-09");
  assert.equal(await group.getAttribute("aria-pressed"), "true");
  await page.reload();
  assert.equal(await day.inputValue(), "2027-02-09");
  assert.equal(await group.getAttribute("aria-pressed"), "true");
  await page.close();
}

check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
