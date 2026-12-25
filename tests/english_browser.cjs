const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const english = require("../src/en.json");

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
    const languages = page.locator(".kn-languages");
    await languages.locator("summary").click();
    assert.equal(await languages.locator("a[aria-current]").getAttribute("lang"),"es");
    await languages.getByRole("link", { name:"English" }).click();
    await page.locator('html[lang="en"]').waitFor({ state: "attached" });
    await page.getByRole("heading", { name: english["Un viaje, un solo plan."] }).waitFor();
    assert.equal(await languages.locator("a[aria-current]").getAttribute("lang"),"en");
    assert.equal(await languages.locator("a").count(),4);
    await fits("bienvenida");
    await noSpanish(page.locator("body"), "bienvenida");

    await button(english["Abrir viaje de ejemplo"]).click();
    const tabs = page.getByRole("navigation", { name: english["Vistas del viaje"] });
    await tabs.waitFor();
    const demoId = new URL(page.url()).searchParams.get("viaje");
    const { title } = await (await page.request.get(base + "/api/trips/" + demoId)).json();
    assert.equal(await page.locator(".intro h1").textContent(), english["Hoy en {trip}"].replace("{trip}", title));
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

    for (const tab of ["Hoy", "Viaje", "Cambios", "Billetes"]) {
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

    // Cambiar de idioma conserva la reserva y la vista activa.
    await languages.locator("summary").click();
    await languages.getByRole("link", {name:"Español"}).click();
    await page.locator('html[lang="es"]').waitFor({ state: "attached" });
    await page.getByRole("navigation", { name: "Vistas del viaje" }).getByRole("button", { name: "Viaje", exact: true }).waitFor();
    assert.equal(await page.locator(".intro h1").textContent(), title);
    assert.equal(new URL(page.url()).searchParams.get("lang"), null);
    assert.deepEqual(errors, []);
    console.log("Chrome móvil en inglés · selector, Hoy, Viaje, Cambios, Billetes y diálogos sin desbordes ni textos en español.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2], process.argv[3]).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
