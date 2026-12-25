const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { chromium, webkit } = require("playwright");

async function run(base) {
  const browser = await (process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium).launch();
  try {
    const page = await browser.newPage({ viewport: {width:320, height:724}, isMobile: true });
    page.setDefaultTimeout(7000);
    const callback = base + "/test-client";
    await page.route(callback + "**", route => route.fulfill({ contentType:"text/plain", body:"ok" }));
    // La página puede terminar de cargar antes de que React reciba la sesión.
    const [session] = await Promise.all([
      page.waitForResponse(r => r.url() === base + "/api/session" && r.request().method() === "POST"),
      page.goto(base + "/?lang=es"),
    ]);
    assert.equal(session.status(), 200);
    const account = (await session.json()).mode === "account";
    if (account) {
      await page.getByRole("button", {name:"Entrar con Account"}).click();
      // Antes de iniciar sesión, «Abrir viaje de ejemplo» lleva a la demo pública.
      const menu = page.locator(".trip-menu").getByLabel("Navegación", {exact:true});
      await menu.click();
      await page.getByRole("button", {name:"Cerrar sesión", exact:true}).waitFor();
      await menu.press("Escape");
    }
    await page.getByRole("button", {name:"Abrir viaje de ejemplo"}).click();
    await page.waitForURL(/viaje=/);
    const trip = new URL(page.url()).searchParams.get("viaje");
    const dialog = page.getByRole("dialog");
    await page.locator(".trip-menu summary").click();
    await page.getByRole("button", {name:"Asistentes",exact:true}).click();
    await dialog.getByText("Conectar con OAuth", {exact:true}).waitFor();
    assert.equal(await dialog.getByLabel("URL del servidor").inputValue(), base + "/mcp");
    assert.match(await dialog.innerText(), /Clientes registrados · lector/);
    assert.equal(await dialog.getByLabel("Nombre del asistente").isVisible(), false);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await dialog.getByRole("button", {name:"Copiar URL"}).click();
    await dialog.locator("[data-copy-status]").filter({hasText:/copiado|seleccionado/}).waitFor();
    await page.keyboard.press("Escape");
    const verifier = randomBytes(48).toString("base64url");
    const request = {
      client_id:"lector", redirect_uri:callback, resource:base + "/mcp", response_type:"code", state:"primera",
      scope:"read contribute review", code_challenge_method:"S256", code_challenge:createHash("sha256").update(verifier).digest("base64url"),
    };
    const url = base + "/oauth/authorize?" + new URLSearchParams(request);
    await page.goto(url);
    await page.getByText("Consultar nombres de viajeros, horarios y cambios").waitFor();
    await page.getByRole("button", {name:"Denegar"}).click();
    await page.waitForURL(callback + "**");
    assert.equal(new URL(page.url()).searchParams.get("error"),"access_denied");
    const start = performance.now();
    await page.goto(url);
    if (account) await page.getByText("Antes de conectar, confirmarás tu identidad en Account.").waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.getByLabel("Viaje", {exact:true}).selectOption(trip);
    const read = page.getByRole("checkbox", {name:/Consultar nombres/});
    assert.ok(await read.isChecked());
    assert.ok(!(await page.getByRole("checkbox", {name:/Añadir reservas/}).isChecked()));
    assert.ok(!(await page.getByRole("checkbox", {name:/Aprobar cambios/}).isChecked()));
    await read.uncheck();
    await page.getByRole("button", {name:"Permitir durante una hora"}).click();
    await page.getByText("Elige un permiso o deniega el acceso.").waitFor();
    await read.check();
    await page.getByRole("button", {name:"Permitir durante una hora"}).click();
    await page.waitForURL(callback + "**");
    const code = new URL(page.url()).searchParams.get("code");
    assert.ok(code);
    const endpoint = base + "/api/credentials";
    const grants = async () => (await (await page.request.get(endpoint)).json()).credentials;
    assert.deepEqual(await grants(), []);
    const response = await page.request.post(base + "/oauth/token", {
      form:{client_id:"lector",code,code_verifier:verifier,resource:base + "/mcp",redirect_uri:callback,grant_type:"authorization_code"},
    });
    assert.equal(response.status(),200);
    assert.equal((await response.json()).scope,"read");
    const [grant] = await grants();
    assert.equal(grant.trip, trip);
    assert.deepEqual(grant.effectiveScopes, ["read"]);
    const elapsed = Math.round(performance.now() - start);
    await page.goto(base + "/?lang=en&vista=mis-viajes");
    await page.locator(".trip-menu summary").click();
    await page.getByRole("button", {name:"Assistants",exact:true}).click();
    await dialog.getByText("OAuth · lector").waitFor();
    assert.match(await dialog.innerText(), /Current permissions · Read/);
    await page.goto(base + "/?lang=es&vista=mis-viajes");
    await page.locator(".trip-menu").getByLabel("Navegación", {exact:true}).click();
    await page.getByRole("button", {name:"Asistentes",exact:true}).click();
    await dialog.getByText("OAuth · lector").waitFor();
    assert.match(await dialog.innerText(), /Permisos actuales · Lectura/);
    assert.match(await dialog.innerText(), /Sin uso registrado/);
    assert.match(await dialog.getByRole("button", {name:"Revocar"}).getAttribute("aria-describedby"), /^access-/);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    // Un reloj adelantado no debe hacer que una conexión activa parezca caducada.
    await page.clock.setFixedTime(new Date((grant.expires + 3600) * 1000));
    const active = page.waitForResponse(endpoint);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await (await active).finished();
    await dialog.getByText("Activa", {exact:true}).waitFor();
    // Simulamos una lectura antigua en vuelo y pérdida de red justo tras el POST.
    let finish;
    const delayed = new Promise(resolve => {finish = resolve;});
    let markReady;
    const ready = new Promise(resolve => {markReady = resolve;});
    await page.route(endpoint, async route => {
      const response = await route.fetch();
      markReady();
      await delayed;
      await route.fulfill({ response });
    }, {times:1});
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await ready;
    const disconnected = route => route.abort("internetdisconnected");
    await page.route(endpoint, disconnected);
    await dialog.getByRole("button", {name:"Revocar"}).click();
    await dialog.getByRole("button", {name:"Confirmar revocación"}).click();
    await dialog.getByText(account ? "Acceso revocado en TripPanel. Account confirmó el cierre de esta sesión." : "Conexión eliminada.", {exact:true}).waitFor();
    const stale = page.waitForResponse(endpoint);
    finish();
    await (await stale).finished();
    await page.unroute(endpoint, disconnected);
    await dialog.getByText("OAuth · lector").waitFor({state:"detached"});
    assert.deepEqual(await grants(), []);
    // La caducidad real se prueba en el servidor. Aquí se representa el estado de la API
    // para comprobar la recuperación sin esperar una hora ni entregar otra credencial.
    await page.route(endpoint, route => route.fulfill({ json: { oauth:true, clients:["lector"],
      credentials:[{ ...grant, status:"expired", expires:Math.floor(Date.now()/1000)-1, effectiveScopes:[] }] } }));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await dialog.getByText("Caducada",{exact:true}).waitFor();
    await dialog.getByRole("button",{name:"Reconectar"}).click();
    assert.equal(await dialog.getByLabel("URL del servidor").evaluate(el => el === document.activeElement), true);
    assert.deepEqual(await grants(), []);
    await page.route(endpoint, route => route.fulfill({json:{oauth:true, clients:["otro"], credentials:[{
      ...grant, status:"suspended", recovery:"registration", effectiveScopes:[],
    }]}}));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await dialog.getByText("Suspendida",{exact:true}).waitFor();
    await dialog.getByText("Pide al administrador que revise el registro de este asistente.").waitFor();
    assert.equal(await dialog.getByRole("button",{name:"Reconectar"}).count(), 0);
    assert.ok(await dialog.getByRole("button",{name:"Revocar"}).isVisible());
    console.log(`OAuth · ${account ? "Account" : "local"} · consentimiento, viaje único, lectura en ES/EN y revocación en tres pulsaciones. Flujo automático en ${elapsed} ms.`);
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch(e => {console.error(e);process.exitCode=1;});
