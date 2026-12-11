const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const english = require("../web/i18n-en.js");

// Recorrido principal en inglés a 390 px: el selector de idioma, Hoy, Viaje, Cambios y
// sus diálogos. Comprueba que nada desborda a lo ancho y que no queda ningún texto de la
// interfaz en español (las claves del diccionario con otra traducción).
const spanish = new Set(Object.keys(english).filter((key) => english[key] !== key && !key.includes("{")));

async function run(base) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name) => page.getByRole("button", { name, exact: true });
    const fits = async (where) =>
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), where + ": desborda");
    // Textos de la interfaz visibles: botones, enlaces, títulos, etiquetas y atributos accesibles.
    const leftovers = (scope) =>
      scope.evaluate((root, keys) => {
        const found = new Set();
        const check = (text) => {
          const value = (text || "").replace(/\s+/g, " ").trim();
          if (keys.includes(value)) found.add(value);
        };
        for (const el of root.querySelectorAll("button, a, h1, h2, h3, h4, label, legend, summary, th, option, p.kicker, small")) {
          if (el.closest("[hreflang]") || !el.getClientRects().length) continue;
          check(el.textContent);
        }
        for (const el of root.querySelectorAll("[aria-label], [title], [placeholder]")) {
          for (const name of ["aria-label", "title", "placeholder"]) check(el.getAttribute(name));
        }
        return [...found];
      }, [...spanish]);
    const noSpanish = async (scope, where) => assert.deepEqual(await leftovers(scope), [], where);

    await page.goto(base);
    assert.equal(await page.locator("html").getAttribute("lang"), "es");
    const footer = page.getByRole("navigation", { name: "Idioma" });
    assert.equal(await footer.getByRole("link", { name: "Español" }).getAttribute("aria-current"), "true");

    // La bienvenida ofrece el otro idioma; la elección queda en la cookie.
    await page.locator(".welcome").getByRole("link", { name: "English", exact: true }).click();
    await page.locator('html[lang="en"]').waitFor({ state: "attached" });
    await page.getByRole("heading", { name: english["Un viaje, un solo plan."] }).waitFor();
    const languages = page.getByRole("navigation", { name: "Language" });
    assert.equal(await languages.getByRole("link", { name: "English" }).getAttribute("aria-current"), "true");
    assert.equal(await page.locator(".welcome").getByRole("link", { name: "Español", exact: true }).count(), 1);
    await fits("bienvenida");
    await noSpanish(page.locator("body"), "bienvenida");

    await button(english["Abrir viaje de ejemplo"]).click();
    const tabs = page.getByRole("navigation", { name: english["Vistas del viaje"] });
    await tabs.waitFor();
    const title = await page.locator(".intro h1").textContent();
    await page.reload();
    await tabs.waitFor();
    assert.equal(await page.locator("html").getAttribute("lang"), "en");

    const dialog = page.locator("dialog#dialog");
    const inDialog = async (open, where) => {
      await open();
      await dialog.waitFor();
      await page.waitForTimeout(200);
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), where + ": el diálogo desborda");
      await noSpanish(dialog, where);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
    };

    for (const tab of ["Hoy", "Viaje", "Cambios"]) {
      await tabs.getByRole("button", { name: english[tab], exact: true }).click();
      await tabs.locator('[aria-current="page"]').filter({ hasText: english[tab] }).waitFor();
      await page.waitForTimeout(300);
      await fits(tab);
      await noSpanish(page.locator("body"), tab);
    }
    await inDialog(() => button(english["Añadir reserva"]).click(), "Añadir reserva");
    await inDialog(() => button(english["Compartir"]).click(), "Compartir");
    await inDialog(() => button(english["Ajustes"]).click(), "Ajustes");
    await tabs.getByRole("button", { name: english["Viaje"], exact: true }).click();
    await inDialog(() => page.getByRole("button", { name: /^View booking · / }).first().click(), "Reserva");

    // El pie queda por encima de las vistas fijas y vuelve al español en el mismo viaje.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const back = languages.getByRole("link", { name: "Español" });
    const [link, bar] = [await back.boundingBox(), await tabs.boundingBox()];
    assert.ok(link && bar && link.y + link.height <= bar.y, "el pie queda tapado por las vistas");
    await back.click();
    await page.locator('html[lang="es"]').waitFor({ state: "attached" });
    await page.getByRole("navigation", { name: "Vistas del viaje" }).getByRole("button", { name: "Viaje", exact: true }).waitFor();
    assert.equal(await page.locator(".intro h1").textContent(), title);
    assert.equal(new URL(page.url()).searchParams.get("lang"), null);
    assert.deepEqual(errors, []);
    console.log("Chrome móvil en inglés · selector, Hoy, Viaje, Cambios y diálogos sin desbordes ni textos en español.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2], process.argv[3]).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
