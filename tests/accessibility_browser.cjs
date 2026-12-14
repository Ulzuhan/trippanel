const { chromium, webkit } = require("playwright");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { source } = require("axe-core");
const base = process.argv[2];
const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

// Solo para el ensayo de accesibilidad. Se ejecuta con axe-core y los dos navegadores instalados.
const accessibility = async tags => {
  const scan = await axe.run({ runOnly: { type: "tag", values: tags } });
  const focus = [];
  for (const el of document.querySelectorAll("a[href], button, input, select, summary, textarea")) {
    if (!el.getClientRects().length || el.closest("[inert]") || el.matches(":disabled")) continue;
    if (document.querySelector("dialog[open]") && !el.closest("dialog")) continue;
    el.focus();
    if (el !== document.activeElement) continue;
    const box = el.getBoundingClientRect(), x = (box.left + box.right) / 2, y = (box.top + box.bottom) / 2;
    const hit = document.elementFromPoint(x, y);
    if (hit?.closest("nav.tabs") && !el.closest("nav.tabs")) focus.push(el.textContent.trim().slice(0, 75) || el.name);
  }
  return {
    defects: scan.violations.map(v => [v.id, v.nodes.map(n => n.target.join(" ")).slice(0, 6)]),
    overflow: document.documentElement.scrollWidth > innerWidth + 1,
    obscured: focus.slice(0, 10),
  };
};

const enlargedText = () => {
  const elements = [...document.querySelectorAll("body, body *")].filter(el => el instanceof HTMLElement);
  const previous = elements.map(el => [el, el.style.getPropertyValue("font-size"), el.style.getPropertyPriority("font-size"), Number.parseFloat(getComputedStyle(el).fontSize)]);
  for (const [el, , , px] of previous) el.style.setProperty("font-size", (px * 2) + "px", "important");
  const dialog = document.querySelector("dialog[open]");
  const result = [
    Math.max(0, document.documentElement.scrollWidth - innerWidth),
    dialog ? Math.max(0, dialog.scrollWidth - dialog.clientWidth) : 0,
    [...(dialog || document).querySelectorAll("h1,h2,h3,button,a.button,input,select,textarea[data-link]")].filter(el =>
      el.getClientRects().length && (el.scrollWidth > el.clientWidth + 1 ||
        (el.matches("textarea[data-link]") && el.scrollHeight > el.clientHeight + 1))
    ).slice(0, 7).map(el => el.name || el.dataset.link || el.textContent.trim())
  ];
  for (const [el, size, priority] of previous) {
    if (size) el.style.setProperty("font-size", size, priority);
    else el.style.removeProperty("font-size");
  }
  return result;
};

async function check(engine, colorScheme) {
  const browser = await engine.launch();
  let checked = 0;
  try {
    for (const lang of ["es", "en"]) {
      const labels = lang === "en"
        ? ["Open example trip", "Today", "Trip", "Changes", "Add booking", "Import bookings", "Bookings and tickets", "Share", "Save a copy"]
        : ["Abrir viaje de ejemplo", "Hoy", "Viaje", "Cambios", "Añadir reserva", "Importar reservas", "Reservas y billetes", "Compartir", "Guardar copia"];
      for (const width of [320, 390, 1200]) {
        const page = await browser.newPage({ viewport: { width, height: 800 }, deviceScaleFactor: 1, colorScheme });
        page.on("pageerror", error => {
          console.error(engine.name(), lang, width, error);
          process.exitCode = 1;
        });
        if (engine === chromium) await page.addInitScript({ content: source });
        const button = (i, where = page) => where.getByRole("button", { name: labels[i], exact: true });
        const scan = async name => {
          const result = engine === chromium ? await page.evaluate(accessibility, tags) : await page.evaluate(enlargedText);
          const failed = engine === chromium ? result.defects.length || result.overflow || result.obscured.length :
            result[0] || result[1] || result[2].length;
          if (failed) {
            console.error(engine.name(), colorScheme, lang, width, name, JSON.stringify(result));
            process.exitCode = 1;
          }
          checked++;
        };
        await page.goto(base + "/?lang=" + lang);
        await page.locator(`html[lang="${lang}"]`).waitFor({ state: "attached" });
        await button(0).waitFor();
        await scan("portada");
        const assistants = page.getByRole("button", { name: lang === "en" ? "Assistants" : "Asistentes", exact: true });
        await page.route(base + "/api/credentials", route => route.fulfill({json:{credentials:[]}}), {times:1});
        await assistants.click();
        await page.locator(".oauth-setup summary").click();
        await scan("asistentes sin configurar");
        await page.keyboard.press("Escape");
        await page.locator("dialog").waitFor({state:"hidden"});
        await assistants.click();
        await page.locator(".oauth-setup [data-link]").waitFor();
        await scan("asistentes");
        await page.locator(".manual-setup summary").click();
        await scan("permisos");
        await page.keyboard.press("Escape");
        await page.locator("dialog").waitFor({state:"hidden"});
        await button(0).click();
        await button(1).waitFor();
        await scan("hoy");
        await page.getByRole("button", { name: lang === "en" ? "Airport mode" : "Modo aeropuerto", exact: true }).click();
        await scan("aeropuerto");
        await page.getByRole("button", { name: lang === "en" ? "Back to Today" : "Volver a Hoy", exact: true }).click();
        await button(4).click();
        await scan("alta");
        const dialog = page.getByRole("dialog");
        await button(5, dialog).click();
        await scan("importación");
        await dialog.getByRole("button", { name: lang === "en" ? "Close" : "Cerrar", exact: true }).click();
        await button(2).click();
        await scan("agenda");
        await button(6).click();
        await scan("buscador");
        await dialog.getByRole("button", { name: lang === "en" ? /^View booking ·/ : /^Ver reserva ·/ }).first().click();
        await scan("ficha");
        await dialog.getByRole("button", { name: lang === "en" ? "Correct or cancel" : "Corregir o cancelar", exact: true }).click();
        await scan("corregir");
        await dialog.getByRole("button", { name: lang === "en" ? "Close" : "Cerrar", exact: true }).click();
        await button(3).click();
        await scan("cambios");
        await button(7).click();
        await scan("compartir");
        await dialog.getByRole("button", { name: lang === "en" ? "Close" : "Cerrar", exact: true }).click();
        await button(2).click();
        await button(8).click();
        await scan("copia");
        const trip = new URL(page.url()).searchParams.get("viaje");
        // El mismo viajero administra su ejemplo y solo puede leer el segundo viaje.
        const owner = await browser.newContext();
        const post = async (request, path, data) => {
          const response = await request.post(base + path, { data, failOnStatusCode: true });
          return response.json();
        };
        await post(owner.request, "/api/session", {});
        const other = await post(owner.request, "/api/trips", {
          title:"Cebú", name:"Alex", timezone:"Asia/Manila", date:"2027-03-25",
        });
        const invite = await post(owner.request, "/api/trips/" + other.id + "/invite", {name:"Sam", role:"viewer"});
        await post(page.request, "/api/join", invite);
        await owner.close();
        const params = new URLSearchParams({
          client_id:"lector", redirect_uri:base + "/test-client", resource:base + "/mcp",
          response_type:"code", state:"prueba", scope:"read contribute review",
          code_challenge_method:"S256", code_challenge:createHash("sha256").update(randomBytes(48)).digest("base64url"),
        });
        await page.goto(base + "/oauth/authorize?" + params);
        const choice = page.locator("select[name=trip]");
        await choice.selectOption(trip);
        await scan("consentimiento OAuth");
        const review = page.locator("input[value=review]");
        await review.check();
        await choice.selectOption(other.id);
        assert.ok(await review.isDisabled() && !(await review.isChecked()));
        assert.ok(await page.locator("input[value=contribute]").isDisabled());
        await scan("consentimiento de solo lectura");
        await choice.selectOption(trip);
        assert.ok(await review.isEnabled() && !(await review.isChecked()));
        const read = page.locator("input[value=read]");
        await read.uncheck();
        await page.locator("button[value=yes]").focus();
        await page.keyboard.press("Enter");
        await page.getByRole("alert").waitFor();
        assert.ok(await read.evaluate(el => el === document.activeElement));
        await scan("error de permisos");
        await page.close();
      }
    }
    console.log(engine.name(), colorScheme, checked, "comprobaciones de accesibilidad y ajuste de texto.");
  } finally { await browser.close(); }
}

check(chromium, "dark").then(() => check(chromium, "light")).then(() => check(webkit, "light"))
  .catch(e => { console.error(e); process.exitCode = 1; });
