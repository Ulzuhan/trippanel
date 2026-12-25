// Flujo de producción con datos sintéticos. Las capturas son locales y optativas.
const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium, webkit } = require("playwright");

async function check(base) {
  const engine = process.env.TRIPPANEL_ROUTE_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(7000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => {
      if (/^https?:/.test(req.url()) && new URL(req.url()).origin !== base) errors.push(req.url());
    });
    const button = name => page.getByRole("button", { name, exact: true });
    async function post(context, route, data = {}) {
      const response = await context.request.post(base + route, { data });
      assert.equal(response.status(), 200, await response.text());
      return response.json();
    }
    const position = async selector => {
      const element = page.locator(selector).first();
      await element.waitFor();
      return Math.round((await element.boundingBox()).y);
    };
    async function inspect(name) {
      await page.evaluate(() => document.fonts.ready);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name);
      if (process.env.TRIPPANEL_PREVIEWS) {
        const file = engine.name() + "-" + name + ".png";
        await page.screenshot({ path: path.join(process.env.TRIPPANEL_PREVIEWS, file) });
      }
    }
    await page.goto(base);
    await page.locator(".welcome").waitFor();
    await inspect("inicio");
    await button("Abrir viaje de ejemplo").click();
    await page.locator(".today-ticket").waitFor();
    const demo = "/api/trips/" + new URL(page.url()).searchParams.get("viaje");
    for (const message of ["m01", "m02", "m03"]) await post(page, demo + "/replay/" + message);
    await page.reload();
    const ticket = await position(".today-ticket [data-boarding]");
    const risk = await position(".today-next .notice.alert");
    const cover = page.locator(".tp-hero img");
    await cover.evaluate(el => el.decode());
    assert.ok(await cover.evaluate(el => el.naturalWidth > 0 && el.clientHeight > 0), "Se carga la portada de Hoy");
    await inspect("hoy");
    assert.ok(ticket > 0 && ticket < 770 && risk > 0 && risk < 770);
    await button("Viaje").press("Enter");
    await page.locator(".plan .row").first().waitFor();
    await page.locator(".tp-day-header").first().waitFor();
    await inspect("viaje");
    const first = await position(".plan .row");
    console.log(engine.name(), { ticket, risk, first });
    assert.ok(first > 0 && first < 350, "La primera reserva debe empezar antes del píxel 350 a 390 × 844");
    assert.ok(await button("Viaje").evaluate(el => document.activeElement === el));
    await button("Cambios").click();
    await page.locator(".changes-layout").waitFor();
    await inspect("cambios");
    await page.setViewportSize({ width: 1280, height: 940 });
    await button("Viaje").press("Enter");
    assert.ok(await button("Viaje").evaluate(el => document.activeElement === el));
    await page.locator("#trip-map[data-status=ready]").waitFor();
    await inspect("mapa");
    assert.equal(await page.locator("nav.tabs").count(), 1);
    await button("Hoy").click();
    await page.locator(".today-ticket").waitFor();
    await inspect("hoy-escritorio");

    const title = "京都から東京へ · رحلتي · " + "Tromsø".repeat(11);
    const { id } = await post(page, "/api/trips", {
      title, name: "Alex", date: "2030-01-01", timezone: "Asia/Tokyo"
    });
    const api = "/api/trips/" + id;
    await page.goto(base + "/?vista=mis-viajes");
    const link = page.getByRole("link", { name: title, exact: true });
    await link.waitFor();
    assert.equal(await page.locator(".my-trip-list canvas[aria-hidden=true]").count(), 2);
    await inspect("viajes");
    await page.setViewportSize({ width: 320, height: 760 });
    await inspect("galeria");
    await link.click();
    await page.getByRole("heading", { name: title, exact: true }).waitFor();
    await inspect("vacio");
    assert.equal(await page.locator(".today-ticket").count(), 0);
    const { me } = await (await page.request.get(base + api)).json();
    await post(page, api + "/bookings", {
      kind: "flight", date: "2030-01-02", from: "Madrid (MAD)", to: "París (CDG)",
      depart: "04:15", arrive: "05:45", travelers: [me], flightNumber: "TP123"
    });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto(base + "/?viaje=" + id + "&vista=viaje");
    await page.locator(".plan .row [data-action=detail]").first().waitFor();
    await inspect("oscuro");
    await page.locator(".plan .row [data-action=detail]").first().press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(await dialog.locator('a[href="/guia-filipinas"]').count(), 0);
    await page.keyboard.press("Escape");
    await button("Guardar copia").click();
    await dialog.waitFor();
    assert.equal(await dialog.locator('input[name="guide"]:checked').count(), 0);
    assert.equal(await dialog.locator(".destination-guides[open]").count(), 0);
    await page.keyboard.press("Escape");
    const viewer = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await post(viewer, "/api/session");
    await post(viewer, "/api/join", await post(page, api + "/invite", { name: "Sam", role: "viewer" }));
    await viewer.goto(base + "/?lang=en&viaje=" + id + "&vista=viaje");
    await viewer.locator(".journey-nav").waitFor();
    assert.equal(await viewer.locator("html").getAttribute("lang"), "en");
    assert.equal(await viewer.locator('.intro [data-action]').count(), 0);
    assert.equal(await viewer.locator("button[data-action=add]").count(), 0);
    await viewer.close();

    // El mismo panel para un viaje ordinario de varios días y sin vuelos.
    const rail = await post(page, "/api/trips", {
      title: "Costa vasca en tren", name: "Ane", date: "2030-05-16", timezone: "Europe/Madrid"
    });
    const route = "/api/trips/" + rail.id;
    const traveler = (await (await page.request.get(base + route)).json()).me;
    const stops = [
      ["Bilbao", 43.26, -2.93], ["Gernika", 43.31, -2.68],
      ["Donostia", 43.32, -1.98], ["Hendaia", 43.36, -1.77],
    ];
    for (const [index, day] of ["16", "17", "18"].entries()) {
      const from = stops[index], to = stops[index + 1];
      const train = await post(page, route + "/bookings", {
        kind: "train", travelers: [traveler], date: "2030-05-" + day,
        from: from[0], to: to[0], trainNumber: "TP20" + index,
        depart: ["09:20", "11:10", "10:30"][index], arrive: ["10:10", "13:25", "11:15"][index]
      });
      for (const [slot, [, lat, lon]] of [["from", from], ["to", to]]) {
        await post(page, route + "/bookings/" + train.id + "/place", { slot, lat, lon, version: 0 });
      }
    }
    await page.setViewportSize({ width: 1340, height: 940 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto(base + "/?viaje=" + rail.id + "&vista=viaje");
    await page.locator("#trip-map[data-status=ready]").waitFor();
    assert.equal(await page.locator(".plan .row").count(), 3);
    assert.equal(await page.locator("#map-index-label").innerText(), "6 paradas en 4 puntos");
    assert.equal(await page.locator(".day-controls [data-plan-date]").count(), 3);
    await inspect("costa-vasca");
    await page.locator('[data-plan-date="2030-05-17"]').press("Enter");
    assert.equal(await page.locator(".plan .row").count(), 1);
    assert.match(await page.locator(".plan .row").innerText(), /Gernika.*Donostia/);
    await page.setViewportSize({ width: 390, height: 844 });
    await button("Mostrar mapa").waitFor();
    assert.equal(await page.locator("#plan-day").inputValue(), "2030-05-17");
    await page.goto(base + "/?vista=mis-viajes");
    await page.locator(".my-trip-list").waitFor();
    await page.waitForFunction(() => document.querySelector(".my-trip-list canvas")
      ?.getContext("2d").getImageData(0, 0, 1, 1).data[3] > 0);
    await inspect("varios-viajes");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
