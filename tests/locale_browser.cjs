const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");

async function check(base) {
  const browser = await (process.env.TRIPPANEL_ROUTE_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(7500);
    await page.goto(base + "/?lang=es");
    await page.locator('[data-action="demo"]').click();
    await page.locator(".today-ticket").waitFor();
    const trip = new URL(page.url()).searchParams.get("viaje");
    assert.ok(trip);
    await page.locator('[data-id="Viaje"]').click();
    await page.locator("#plan-day").selectOption({ index: 1 });
    await page.locator('[data-action="filter"][data-id="all"]').click();
    const state = await page.evaluate(() => history.state);
    assert.ok(state.day);
    assert.equal(state.mine, false);
    for (const [lang, journey] of [["fr", "Voyage"], ["de", "Reise"], ["en", "Trip"], ["es", "Viaje"]]) {
      const menu = page.locator(".kn-languages");
      await menu.locator("summary").click();
      await menu.locator(`a[lang="${lang}"]`).click();
      await page.locator(`html[lang="${lang}"] .plan .row`).first().waitFor();
      assert.equal(await menu.locator("[aria-current]").getAttribute("lang"), lang);
      assert.equal((await page.locator("nav.tabs .active").innerText()).trim(), journey);
      assert.equal(await page.locator("#plan-day").inputValue(), state.day);
      assert.deepEqual(await page.evaluate(() => history.state), state);
      assert.equal(new URL(page.url()).searchParams.get("viaje"), trip);
      assert.equal((await page.context().cookies()).find(c => c.name === "tp_lang").value, lang);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
