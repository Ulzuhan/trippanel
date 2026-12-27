const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// Selector de aplicaciones y pie de KaiCorp Labs, como en la instalación de KaiCorp: a 360 px
// en español e inglés y en escritorio. cmd/webcheck la activa solo para este recorrido.
const FOOTER = ["TabUp", "QR-Forge", "DocDrop", "SecretDrop", "Pixelforge", "LinkUp", "TripPanel"];

const APPS = ["TripPanel","TabUp","DocDrop","SecretDrop","LinkUp","QR-Forge","Pixelforge","StatusDrop","OneLeft","Games"];
async function run(base) {
  const browser = await chromium.launch();
  try {
    const errors = [];
    const open = async (context, path = "") => {
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(base + path);
      return page;
    };
    const fits = async (page, where) =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), where + ": desborda");
    // Abre el panel, comprueba su contenido y que cabe en la ventana, y lo cierra con Escape.
    const switcher = async (page, label, current, account) => {
      const trigger = page.locator(".kn-trigger");
      assert.equal(await trigger.getAttribute("aria-label"),label);
      const panel = page.locator("#kc-app-switcher");
      assert.equal(await panel.isVisible(), false);
      await trigger.click();
      await panel.waitFor();
      await page.waitForTimeout(300);
      const rows = panel.locator(".kc-switcher-list a");
      assert.deepEqual(await rows.locator(".kn-label > span:first-child").allTextContents(), APPS);
      const here = panel.locator('a[aria-current="page"]');
      assert.equal(await here.count(), 1);
      assert.equal(await here.locator(".kn-check").textContent(), current);
      assert.equal(await here.getAttribute("href"), "/");
      assert.ok((await rows.evaluateAll((links) => links.map((a) => a.href))).every((href) => !href.includes("sso")));
      const language = account === "Mi cuenta" ? "es" : "en";
      const hints = "?lang=" + language + "&kc_theme=system";
      assert.equal(await panel.getByRole("link", { name: account, exact: true }).getAttribute("href"), "https://account.kaicorplabs.com/entrar" + hints);
      assert.equal(await rows.filter({ hasText: "StatusDrop" }).getAttribute("href"), "https://status.kaicorplabs.com/app" + hints);
      assert.equal(await panel.locator('a[href^="https://status.kaicorplabs.com/"]:not(.kc-switcher-link)').getAttribute("href"), "https://status.kaicorplabs.com/" + hints);
      const [box, button, size] = [await panel.boundingBox(), await trigger.boundingBox(), page.viewportSize()];
      assert.ok(box.x >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height, "el panel se sale de la ventana");
      assert.ok(box.y >= button.y + button.height - 1, "el panel tapa su botón");
      await fits(page, "selector abierto");
      await page.keyboard.press("Escape");
      await panel.waitFor({ state: "hidden" });
    };
    const footer = async (page, label, links, by) => {
      const services = page.getByRole("navigation", { name: label, exact: true });
      assert.deepEqual(await services.getByRole("link").allTextContents(), links);
      assert.equal(await services.locator('[aria-current="page"]').textContent(), "TripPanel");
      const maker = page.locator(".house-by");
      assert.equal((await maker.textContent()).trim(), by);
      assert.equal(await maker.getAttribute("href"), "https://kaicorplabs.com/");
      assert.ok(await maker.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0), "no carga el escudo");
    };
    const others = FOOTER.filter((name) => name !== "TripPanel");

    const phone = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
    const page = await open(phone);
    await page.locator(".welcome").waitFor();
    await fits(page, "bienvenida");
    // En el móvil la placa hace de marca: el nombre cede su sitio al selector.
    assert.equal(await page.locator(".kn-brand > span:last-child").isVisible(), false);
    await page.getByRole("link", { name: "TripPanel, inicio", exact: true }).waitFor();
    await switcher(page, "Cambiar de aplicación", "✓", "Mi cuenta");
    await footer(page, "Servicios de KaiCorp Labs", [...others, "Cuenta", "Privacidad"], "Hecho por KaiCorp Labs");

    // Dentro de un viaje la cabecera no desborda y el pie queda por encima de las vistas fijas.
    await page.getByRole("button", { name: "Abrir viaje de ejemplo", exact: true }).click();
    const tabs = page.getByRole("navigation", { name: "Vistas del viaje" });
    await tabs.waitFor();
    await fits(page, "viaje");
    const footerLinks = page.getByRole("navigation", { name: "Servicios de KaiCorp Labs" });
    assert.deepEqual(await footerLinks.getByRole("link").allTextContents(), ["Privacidad"]);
    await switcher(page, "Cambiar de aplicación", "✓", "Mi cuenta");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const bar = await tabs.boundingBox();
    const lowest = await page.locator(".house").evaluate((house) =>
      Math.max(...[...house.querySelectorAll("a, [aria-current]")].map((el) => el.getBoundingClientRect().bottom)));
    assert.ok(lowest <= bar.y, "el pie queda tapado por las vistas");
    assert.equal(await page.locator(".kn-languages a").count(),4);
    await page.getByRole("link", { name: "TripPanel, mis viajes", exact: true }).click();
    const list = page.getByRole("list").filter({ has: page.getByRole("link", { name: "Filipinas", exact: true }) });
    await list.getByText(/Inicio del viaje/).waitFor();
    await fits(page, "mis viajes");
    await list.getByRole("link", { name: "Filipinas", exact: true }).click();
    await tabs.waitFor();
    await page.getByRole("combobox", { name: "Mis viajes" }).selectOption("");
    await page.getByRole("heading", { name: "Mis viajes", exact: true }).waitFor();
    const longTitle = "Preparativos de un viaje con un nombre muy largo para comprobar que se lee completo en una pantalla estrecha";
    const created = await page.request.post(base + "/api/trips", {
      data: { title: longTitle, name: "Alex", date: "2027-06-09", timezone: "Europe/Madrid" },
    });
    assert.equal(created.status(), 200);
    await page.reload();
    await page.getByRole("link", { name: longTitle, exact: true }).waitFor();
    assert.equal(await page.locator(".my-trip-list li").count(), 2);
    await fits(page, "varios viajes con un título largo");
    const empty = await open(await browser.newContext(), "/?vista=mis-viajes");
    await empty.getByText("Todavía no tienes viajes.", { exact: true }).waitFor();
    await empty.getByRole("button", { name: "Crear viaje", exact: true }).waitFor();
    await empty.close();

    const englishPhone = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
    const english = await open(englishPhone, "/?lang=en");
    await english.locator('html[lang="en"]').waitFor({ state: "attached" });
    await fits(english, "inglés");
    await switcher(english, "Switch apps", "✓", "My account");
    await footer(english, "KaiCorp Labs services", [...others, "Account", "Privacy"], "Built by KaiCorp Labs");
    assert.deepEqual(
      await english.locator(".kc-switcher-desc").allTextContents(),
      ["Group travel","Shared expenses","Large files","One-time secrets","Short links","Dynamic QR codes","Image tools","Uptime monitoring","Game library","Playable demos"],
    );

    const desk = await open(await browser.newContext({ viewport: { width: 1180, height: 800 } }));
    await desk.locator(".welcome").waitFor();
    assert.equal(await desk.locator(".kn-brand > span:last-child").isVisible(), true);
    await switcher(desk, "Cambiar de aplicación", "✓", "Mi cuenta");
    await footer(desk, "Servicios de KaiCorp Labs", [...others, "Cuenta", "Privacidad"], "Hecho por KaiCorp Labs");
    const [mark, name] = [await desk.locator(".kn-trigger").boundingBox(), await desk.locator(".kn-brand").boundingBox()];
    assert.ok(mark.x + mark.width <= name.x, "el selector va a la izquierda de la marca");

    assert.deepEqual(errors, []);
    console.log("Chrome · selector de aplicaciones y pie de KaiCorp Labs en móvil, inglés y escritorio.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
