const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { chromium, webkit } = require("playwright");
const origin = process.argv[2];
const engine = process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium;

async function post(page, path, data = {}) {
  const reply = await page.request.post(origin + path, { data, failOnStatusCode: true });
  return reply.json();
}

const action = (root, key, id) => root.locator('[data-action="' + key + '"][data-id="' + id + '"]');

async function decide(page, api, kind, id) {
  await action(page, "consider-" + kind, id).click();
  const confirmation = page.locator("dialog[open]");
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith(api + "/changes/" + id + "/" + kind)),
    action(confirmation, kind, id).click(),
  ]);
  assert.equal(response.status(), 200);
  await confirmation.waitFor({ state: "hidden" });
  return response.json();
}

// A second browser is reading the pass when the first traveler changes the flight.
// The old PDF must not acquire the new departure time, even after a refresh.
async function review(browser) {
  const alex = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const sam = await browser.newPage({ viewport: { width: 390, height: 844 } });
  for (const page of [alex, sam]) {
    page.setDefaultTimeout(8000);
    await post(page, "/api/session");
  }
  const { id } = await post(alex, "/api/demo");
  const api = "/api/trips/" + id;
  const url = origin + "/?viaje=" + id + "&lang=es";
  await post(sam, "/api/join", await post(alex, api + "/invite", { member: "sam" }));
  const pdf = await readFile(path.join(__dirname, "../fixtures/billete-vuelo.pdf"));
  const file = await post(sam, api + "/documents", {
    booking: "flight-a",
    requestId: "pass-sam",
    name: "Sam-204.pdf",
    travelers: [],
    file: pdf.toString("base64"),
  });
  await post(alex, api + "/connection-estimate", {
    arriving: "ferry-a",
    departing: "flight-a",
    minimum: 45,
    maximum: 60,
    source: "provider",
    version: 0,
  });
  for (const k of ["m01", "m02", "m03"]) await post(alex, api + "/replay/" + k);
  await sam.goto(url + "&vista=billetes");
  const search = sam.locator("#pass-search");
  await search.fill("tpf-204");
  const card = (status) => sam.locator('.tp-pass[data-state="' + status + '"]');
  await card("current").click();
  const modal = sam.locator("dialog[open]");
  const original = modal.locator(".tp-original");
  const doc = api + "/documents/" + file.id + "?open=1";
  assert.equal(await original.getAttribute("href"), doc);
  await alex.goto(url);
  assert.match(await alex.locator(".today-connection .tp-result").innerText(), /2.*05.*2.*20/);
  // The full day's agenda moves below the trip card on small tablets.
  // Check the rendered rail, since its parent can hide a clipped column.
  for (const width of [740, 741, 768, 840, 841, 1440]) {
    await alex.setViewportSize({ width, height: 960 });
    const agenda = alex.locator(".tp-day");
    await agenda.waitFor();
    await alex.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    const rect = await agenda.boundingBox();
    assert.ok(
      rect && rect.width >= 220 && rect.x >= -1 && rect.x + rect.width <= width + 1,
      "Agenda at " + width + " " + JSON.stringify(rect),
    );
    const cardBounds = await alex.locator(".today-next").boundingBox();
    assert.ok(
      cardBounds &&
        (rect.y >= cardBounds.y + cardBounds.height - 1 || rect.x >= cardBounds.x + cardBounds.width - 1),
      "Separate panels at " + width,
    );
  }
  await alex.locator('.today-connection [data-action="connection"]').click();
  assert.match(await alex.locator(".tp-pending-link .tp-late").innerText(), /20.*35/);
  await action(alex.locator("dialog"), "review-schedule", "m03").click();
  await action(alex, "consider-approve", "m03").click();
  await alex.keyboard.press("Escape");
  await action(alex, "consider-approve", "m03").and(alex.locator(":focus")).waitFor();
  const booking = async (key) =>
    (await (await alex.request.get(origin + api)).json()).bookings.find((b) => b.id === key);
  assert.equal((await booking("flight-a")).depart, "15:40");
  const separate = await booking("flight-b");
  await decide(alex, api, "approve", "m03");
  await sam.evaluate(() => dispatchEvent(new Event("focus")));
  await modal.waitFor({ state: "hidden" });
  await card("previous").waitFor();
  assert.equal(await search.inputValue(), "tpf-204");
  assert.equal((await booking("flight-a")).depart, "13:00");
  assert.deepEqual(await booking("flight-b"), separate);
  await search.fill("TPF 202");
  await card("pending").waitFor();
  await search.fill("Sam-204");
  await card("previous").click();
  await modal.locator(".tp-caution").waitFor();
  assert.equal(await original.getAttribute("href"), doc);
  assert.match(await modal.locator(".tp-paper-top").innerText(), /15:40/);
  assert.doesNotMatch(await modal.locator(".tp-paper-top").innerText(), /13:00/);
  const restored = await decide(alex, api, "undo", "m03");
  await sam.evaluate(() => dispatchEvent(new Event("focus")));
  await modal.waitFor({ state: "hidden" });
  await card("current").waitFor();
  assert.equal((await booking("flight-a")).depart, "15:40");
  await decide(alex, api, "decline", restored.id);
  const next = await decide(alex, api, "reopen", restored.id);
  await action(alex, "consider-approve", next.id).waitFor();
  assert.equal((await booking("flight-a")).depart, "15:40");
  assert.deepEqual(await (await sam.request.get(origin + doc)).body(), pdf);
  assert.equal((await alex.request.get(origin + doc)).status(), 404);
}

// Even a one-person trip can have another browser approving a new schedule.
async function soloTicket(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobile = await context.newPage();
  mobile.setDefaultTimeout(5500);
  await post(mobile, "/api/session");
  const { id } = await post(mobile, "/api/trips", {
    name: "Sam",
    title: "Solo",
    date: "2031-02-06",
    timezone: "Asia/Manila",
  });
  const api = "/api/trips/" + id;
  const reader = async () => (await mobile.request.get(origin + api, { failOnStatusCode: true })).json();
  const { me, members } = await reader();
  assert.equal(members.length, 1);
  const file = await readFile(path.join(__dirname, "../fixtures/billete-ferry.pdf"));
  const { id: booking } = await post(mobile, api + "/bookings", {
    kind: "ferry",
    date: "2031-02-06",
    from: "Tagbilaran",
    to: "Cebú",
    depart: "09:50",
    arrive: "11:50",
    travelers: [me],
    pdf: file.toString("base64"),
  });
  await mobile.goto(origin + "/?lang=es&vista=billetes&viaje=" + id);
  await mobile.locator(".tp-pass[data-state=current]").click();
  const pass = mobile.locator("dialog[open] .tp-ticket-view");
  await pass.waitFor();
  const desk = await mobile.context().newPage();
  await post(desk, api + "/proposals", { booking, time: "10:40", reason: "Nuevo horario" });
  const change = (await reader()).changes.find((c) => c.status === "pending" && c.booking === booking);
  await post(desk, api + "/changes/" + change.id + "/approve");
  await desk.close();
  await mobile.bringToFront();
  await mobile.evaluate(() => dispatchEvent(new Event("focus")));
  await pass.waitFor({ state: "hidden" });
  await mobile.locator(".tp-pass[data-state=previous]").click();
  assert.match(await pass.locator(".tp-paper-top").innerText(), /09:50/);
  await context.close();
}

(async () => {
  const browser = await engine.launch();
  try {
    await review(browser);
    await soloTicket(browser);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
