const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { createHash, randomBytes } = require("node:crypto");
const { chromium, webkit } = require("playwright");
const { source } = require("axe-core");

async function run(base) {
  const engine = process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  // Account completes via a chain of redirects. Receive the final hop over
  // a real loopback socket, including in WebKit which follows it internally.
  const receiver = createServer((_, response) => {
    response.setHeader("Content-Type", "text/plain");
    response.end("ok");
  });
  try {
    await new Promise((resolve, reject) => receiver.once("error", reject).listen(0, "127.0.0.1", resolve));
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      colorScheme: "light",
    });
    context.setDefaultTimeout(8500);
    if (engine === chromium) await context.addInitScript({ content: source });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const dialog = page.getByRole("dialog");
    const setup = dialog.locator(".setup-guide");
    const button = (name, scope = setup) =>
      scope.getByRole("button", { name, exact: typeof name === "string" });
    const captures = process.env.TRIPPANEL_PREVIEWS;
    async function audit(name, target = page) {
      if (target === page) {
        await dialog.evaluate((el) => (el.scrollTop = 0));
        assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), name + " overflow");
      }
      assert.ok(
        await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        name + " viewport"
      );
      if (engine === chromium) {
        const defects = await target.evaluate(async () => {
          const scan = await axe.run(document.querySelector("dialog[open]") || document, {
            runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
          });
          return scan.violations.map((v) => [v.id, v.nodes.map((n) => n.target)]);
        });
        assert.deepEqual(defects, [], name + " " + JSON.stringify(defects));
      }
      if (captures) {
        await target.evaluate(() => document.fonts.ready);
        await target.screenshot({
          path: captures + "/" + name + ".png",
          animations: "disabled",
          fullPage: target !== page,
        });
      }
    }
    // La página puede terminar de cargar antes de que React reciba la sesión.
    const [session] = await Promise.all([
      page.waitForResponse(r => r.url() === base + "/api/session" && r.request().method() === "POST"),
      page.goto(base + "/?lang=es"),
    ]);
    assert.equal(session.status(), 200);
    const account = (await session.json()).mode === "account";
    if (account) {
      await button("Entrar con Account", page).click();
      const menu = page.locator(".trip-menu").getByLabel("Navegación", { exact: true });
      await menu.click();
      await button("Cerrar sesión", page).waitFor();
      await menu.press("Escape");
    }
    await button("Abrir viaje de ejemplo", page).click();
    await page.waitForURL(/viaje=/);
    const trip = new URL(page.url()).searchParams.get("viaje");
    const list = async () => (await page.request.get(base + "/api/credentials")).json();
    await page.locator(".trip-menu summary").click();
    await button("Asistentes", page).click();
    await setup.getByText("Conecta tu asistente").waitFor();
    await audit("01-eleccion");
    await page.setViewportSize({ width: 320, height: 720 });
    await button(/^Codex/).click();
    assert.match(await setup.getByRole("textbox", { name: "Configuración de Codex" }).inputValue(), /48191/);
    await audit("02-codex");
    await button(/Volver/).click();
    await button(/^Claude Code/).click();
    assert.match(
      await setup.getByRole("textbox", { name: "Añadir el servidor" }).inputValue(),
      /--callback-port 48193/
    );
    await audit("03-claude");
    await setup.locator("summary").click();
    await setup.getByText(/CLAUDE_CONFIG_DIR/).waitFor();
    await button(/Volver/).click();
    await button(/^ChatGPT/).click();
    await setup.getByText(/User-Defined OAuth Client/).waitFor();
    await setup.getByText(/URL HTTPS accesible/).waitFor();
    const stable = "https://chatgpt.com/connector_platform_oauth_redirect";
    assert.equal(await setup.locator("code").innerText(), stable);
    await button("Registrar y ver configuración").click();
    assert.deepEqual((await list()).personalClients, []);
    await setup.getByRole("checkbox").check();
    await page.setViewportSize({ width: 1120, height: 1060 });
    await audit("10-chatgpt");
    await button("Registrar y ver configuración").click();
    await setup.getByText(/Pega el identificador/).waitFor();
    const [gpt] = (await list()).personalClients;
    assert.equal(gpt.redirect, stable);
    assert.equal(await setup.getByRole("textbox", { name: /Identificador público/ }).inputValue(), gpt.id);
    await setup.getByText(/deja solo «read»/).waitFor();
    await audit("11-chatgpt-permisos");
    await setup.getByText("Revisar servidor y dirección de retorno").click();
    assert.equal(await setup.locator("code").innerText(), stable);
    assert.equal(await setup.getByRole("textbox", { name: "URL del servidor" }).inputValue(), base + "/mcp");
    await button(/Volver/).click();
    assert.equal(await button(/^ChatGPT/).count(), 1);
    await button(/^ChatGPT/).click();
    await button("Eliminar asistente").click();
    await button("Eliminar y revocar").click();
    await setup.getByText(/Asistente eliminado/).waitFor();
    await page.setViewportSize({ width: 320, height: 720 });
    // Focus the first field as soon as it is available, before the next paint.
    // A delayed heading focus would steal the first keystrokes on a busy device.
    await setup.evaluate((guide) => {
      const observer = new MutationObserver(() => {
        const input = guide.querySelector('input[name="assistantName"]');
        if (!input) return;
        observer.disconnect();
        input.focus();
      });
      observer.observe(guide, { childList: true, subtree: true });
    });
    await button(/^Otro asistente/).click();
    const name = setup.getByLabel("Nombre para reconocerlo");
    assert.ok(
      await name.evaluate(async (input) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return document.activeElement === input;
      }),
      "El título de la guía ha quitado el foco al nombre del asistente"
    );
    const callback = setup.getByLabel("Dirección de retorno exacta");
    const uri = "http://127.0.0.1:" + receiver.address().port + "/callback";
    await name.fill("Mi agenda");
    assert.equal(await name.inputValue(), "Mi agenda");
    await callback.fill(uri + "?x=1");
    await button("Registrar y ver configuración").click();
    assert.deepEqual((await list()).personalClients, []);
    await setup.getByRole("checkbox").check();
    await button("Registrar y ver configuración").click();
    await setup.getByText(/Revisa el retorno/).waitFor();
    await callback.fill(uri);
    assert.ok(!(await setup.getByRole("checkbox").isChecked()));
    await setup.getByRole("checkbox").check();
    const reloaded = page.waitForResponse(base + "/api/trips/" + trip + "/credentials");
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await (await reloaded).finished();
    assert.equal(await name.inputValue(), "Mi agenda");
    assert.ok(await setup.getByRole("checkbox").isChecked());
    await audit("04-estrecho");
    await page.setViewportSize({ width: 1280, height: 1120 });
    await button("Registrar y ver configuración").click();
    await setup.getByText(/Asistente registrado/).waitFor();
    const client = (await list()).personalClients[0];
    assert.equal(client.redirect, uri);
    assert.equal(
      await setup.getByRole("textbox", { name: "Identificador público (client_id)" }).inputValue(),
      client.id
    );
    assert.equal(await setup.getByRole("textbox", { name: "URL del servidor" }).inputValue(), base + "/mcp");
    await audit("05-configuracion");
    await button("Comprobar conexión").click();
    await setup.getByText(/No hay una conexión activa/).waitFor();
    const auth = await context.newPage();
    const verifier = randomBytes(48).toString("base64url");
    const common = { client_id: client.id, redirect_uri: uri, resource: base + "/mcp" };
    const url =
      base +
      "/oauth/authorize?" +
      new URLSearchParams({
        ...common,
        response_type: "code",
        scope: "read contribute review",
        state: "ejemplo",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      });
    await auth.goto(url);
    await auth.getByText("Mi agenda", { exact: true }).waitFor();
    await button("Denegar", auth).click();
    await auth.waitForURL(uri + "**");
    assert.equal(new URL(auth.url()).searchParams.get("error"), "access_denied");
    assert.deepEqual((await list()).credentials, []);
    await auth.goto(url);
    await auth.getByLabel("Viaje", { exact: true }).selectOption(trip);
    assert.equal(await auth.locator("input:checked").count(), 1);
    assert.ok(await auth.getByRole("checkbox", { name: /Consultar nombres/ }).isChecked());
    await audit("06-consentimiento", auth);
    await button("Permitir durante una hora", auth).click();
    await auth.waitForURL(uri + "**");
    const code = new URL(auth.url()).searchParams.get("code");
    assert.ok(code);
    const response = await page.request.post(base + "/oauth/token", {
      form: { ...common, grant_type: "authorization_code", code, code_verifier: verifier },
    });
    assert.equal(response.status(), 200);
    const token = await response.json();
    assert.equal(token.scope, "read");
    assert.equal(token.expires_in, 3600);
    await auth.close();
    await page.bringToFront();
    await button("Comprobar conexión").click();
    await setup.getByText(/Acceso autorizado/).waitFor();
    const failed = await page.request.post(base + "/mcp", {
      headers: {
        Authorization: "Bearer " + token.access_token,
        Accept: "application/json, text/event-stream",
      },
      data: { jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "add_booking", arguments: {} } },
    });
    assert.ok((await failed.json()).result.isError);
    await button("Comprobar conexión").click();
    await setup.getByText(/Acceso autorizado/).waitFor();
    const ask = () =>
      page.request.post(base + "/mcp", {
        headers: {
          Authorization: "Bearer " + token.access_token,
          Accept: "application/json, text/event-stream",
        },
        data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_trips", arguments: {} } },
      });
    const result = await ask();
    assert.equal(result.status(), 200);
    assert.deepEqual(
      (await result.json()).result.structuredContent.trips.map((t) => t.id),
      [trip]
    );
    await button("Comprobar conexión").click();
    await setup.getByText(/Conexión verificada/).waitFor();
    await audit("07-verificada");
    await page.goto(base + "/?lang=es&vista=mis-viajes");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator(".trip-menu summary").click();
    await button("Asistentes", page).click();
    await button(/^Mi agenda/).click();
    await button("Eliminar asistente").click();
    await button("Cancelar").click();
    await page.waitForFunction(() => document.activeElement?.textContent === "Eliminar asistente");
    assert.equal((await ask()).status(), 200);
    await button("Eliminar asistente").click();
    await audit("08-eliminar");
    await button("Eliminar y revocar").click();
    await setup.getByText(/Asistente eliminado/).waitFor();
    assert.deepEqual((await list()).credentials, []);
    assert.deepEqual((await list()).personalClients, []);
    assert.equal((await ask()).status(), 401);
    await button(/^Otro asistente/).click();
    await page.setViewportSize({ width: 1120, height: 910 });
    await audit("09-registro");
    await page.goto(base + "/?lang=en&vista=mis-viajes");
    await page.setViewportSize({ width: 320, height: 720 });
    await page.locator(".trip-menu summary").click();
    await button("Assistants", page).click();
    await button(/^ChatGPT/).click();
    await setup.getByText(/In Advanced OAuth settings/).waitFor();
    await button(/Back/).click();
    await button(/^Another assistant/).click();
    await setup.getByLabel("Exact redirect URI").waitFor();
    assert.deepEqual(errors, []);
    console.log(
      "OAuth personal · " +
        (account ? "Account" : "local") +
        " · " +
        engine.name() +
        " · ES/EN, consentimiento, acceso y revocación."
    );
  } finally {
    receiver.close();
    await browser.close();
  }
}
run(process.argv[2]).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
