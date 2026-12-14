const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
    });
    const page = await context.newPage();
    const requests = [], errors = [];
    let failTiles = false;
    page.on("pageerror", (e) => errors.push(e.message));
    await context.route("https://**/*", async (route) => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, "https://tiles.example.test");
      assert.match(url.pathname, /^\/\d+\/\d+\/\d+\.png$/);
      assert.equal(url.search, "");
      const headers = await route.request().allHeaders();
      requests.push({ referrer: headers.referer, cookie: headers.cookie });
      if (failTiles) return route.abort();
      await route.fulfill({
        contentType: "image/png",
        headers: { "access-control-allow-origin": "*" },
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+6jAAAAAASUVORK5CYII=",
          "base64",
        ),
      });
    });
    const response = await page.goto(base);
    assert.match(
      response.headers()["content-security-policy"],
      /img-src 'self' data: https:\/\/tiles\.example\.test;/,
    );
    const button = (name) => page.getByRole("button", { name, exact: true });
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    await button("Mostrar mapa").click();
    await page.locator('#trip-map[data-status="ready"]').waitFor();
    assert.equal(requests.length, 0);
    await button("Mostrar calles").click();
    await page.locator(".leaflet-tile-loaded").first().waitFor();
    const pins = await page.locator(".street-pin").allTextContents();
    const names = await page.locator(".map-stops li strong").allTextContents();
    assert.deepEqual(pins, [
      ...new Set(names.map((v) => v.match(/^(\d+)\./)?.[1]).filter(Boolean)),
    ]);
    await page.getByRole("link", { name: "© OpenStreetMap contributors" })
      .waitFor();
    const first = page.locator(".street-pin").first();
    await first.click();
    await page.locator(".leaflet-popup-content").waitFor();
    assert.equal(
      await page.locator(".leaflet-popup-content").textContent(),
      await first.getAttribute("title"),
    );
    const node = await page.locator(".leaflet-container").elementHandle();
    await Promise.all([page.waitForResponse(r => /\/api\/trips\/[^/]+\?drafts=first$/.test(r.url())), page.evaluate(() => dispatchEvent(new Event("online")))]);
    assert.equal(
      await node.evaluate((el) =>
        el === document.querySelector(".leaflet-container")
      ),
      true,
    );
    await button("Ideas").click();
    await page.locator(".map-panel .empty").waitFor();
    assert.equal(await page.locator(".street-pin").count(), 0);
    const tripId = new URL(page.url()).searchParams.get("viaje");
    const root = base + "/api/trips/" + tripId;
    for (
      const [day, name, lat] of [["2027-02-07", "Mercado", 10.3], [
        "2027-02-08",
        "Paseo",
        10.4,
      ]]
    ) {
      const idea = await page.request.post(root + "/ideas/private-" + day, {
        data: { day, name, lat, lon: 123.9, shared: false, version: 0 },
      });
      assert.equal(idea.status(), 200);
    }
    await Promise.all([page.waitForResponse(r => /\/api\/trips\/[^/]+\?drafts=first$/.test(r.url())), page.evaluate(() => dispatchEvent(new Event("online")))]);
    await page.locator("#plan-day").selectOption("2027-02-08");
    await page.getByTitle("1. Paseo", { exact: true }).waitFor();
    assert.equal(await page.locator(".street-pin").count(), 1);
    await page.locator("#plan-day").selectOption("");
    await button("Confirmado").click();
    await page.locator(".leaflet-tile-loaded").first().waitFor();
    failTiles = true;
    await button("Centrar").first().click();
    await page.getByText("Faltan calles por cargar.", { exact: false })
      .waitFor();
    await button("Volver al mapa sin conexión").click();
    await page.locator('#trip-map[data-status="ready"]').waitFor();
    assert.equal(await page.locator(".leaflet-container").count(), 0);
    assert.ok(
      requests.length > 0 &&
        requests.every((r) => r.referrer === base + "/" && !r.cookie),
    );
    const token = (await (await page.request.post(root + "/invite", {
      data: { member: "noa" },
    })).json()).token;
    const reader = await browser.newContext();
    await reader.request.post(base + "/api/session", { data: {} });
    await reader.request.post(base + "/api/join", { data: { token } });
    const readerPage = await reader.newPage();
    await reader.route("https://**/*", (route) => {
      errors.push("Petición externa de un lector sin paradas");
      return route.abort();
    });
    await readerPage.goto(base + "/?viaje=" + tripId);
    await readerPage.getByRole("button", { name: "Viaje", exact: true })
      .click();
    await readerPage.getByRole("button", { name: "Todo el grupo" }).click();
    await readerPage.locator(".map-panel .empty").waitFor();
    assert.equal(
      await readerPage.getByRole("button", { name: "Mostrar calles" }).count(),
      0,
    );
    await readerPage.getByRole("button", { name: "Ideas", exact: true })
      .click();
    await readerPage.locator(".map-panel .empty").waitFor();
    const offline = await page.request.get(root + "/offline?map=1");
    assert.equal(
      (await offline.body()).includes(Buffer.from("tiles.example.test")),
      false,
    );
    assert.equal(
      offline.headers()["content-security-policy"].includes(
        "tiles.example.test",
      ),
      false,
    );
    const tokenRead =
      (await (await page.request.post(root + "/share", { data: {} })).json())
        .share;
    for (
      const path of [
        "/demo",
        "/s/" + tokenRead,
        "/s/" + tokenRead + "/calendar.ics",
      ]
    ) {
      const publicView = await page.request.get(base + path);
      assert.equal(publicView.status(), 200);
      assert.equal(
        publicView.headers()["content-security-policy"].includes(
          "tiles.example.test",
        ),
        false,
      );
      assert.equal(
        (await publicView.body()).includes(Buffer.from("tiles.example.test")),
        false,
      );
    }
    assert.deepEqual(errors, []);
    console.log(
      "Chrome · activación voluntaria, paradas, atribución, filtros, permisos y caída del proveedor verificados.",
    );
  } finally {
    await browser.close();
  }
}
check(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
