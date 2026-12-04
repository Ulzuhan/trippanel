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
    const status = page.locator(".layout .metadata").first();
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
    assert.match(await status.innerText(), /6\/2\/2027.*23:58/);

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
    assert.match(await status.innerText(), /7\/2\/2027.*00:11/);
    console.log("Hoy · reloj de Manila, llegada tras medianoche sin red y nueva hora confirmada al reconectar.");
  } finally {
    await browser.close();
  }
}

check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
