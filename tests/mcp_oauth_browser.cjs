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
    await page.goto(base + "/?lang=es");
    await page.getByRole("button", {name:"Abrir viaje de ejemplo"}).click();
    await page.waitForURL(/viaje=/);
    const trip = new URL(page.url()).searchParams.get("viaje");
    const verifier = randomBytes(48).toString("base64url");
    const request = {
      client_id:"lector", redirect_uri:callback, resource:base + "/mcp", response_type:"code", state:"primera",
      scope:"read", code_challenge_method:"S256", code_challenge:createHash("sha256").update(verifier).digest("base64url"),
    };
    const url = base + "/oauth/authorize?" + new URLSearchParams(request);
    await page.goto(url);
    await page.getByText("Consultar nombres de viajeros, horarios y cambios").waitFor();
    await page.getByRole("button", {name:"Denegar"}).click();
    await page.waitForURL(callback + "**");
    assert.equal(new URL(page.url()).searchParams.get("error"),"access_denied");
    await page.goto(url);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.getByLabel("Viaje", {exact:true}).selectOption(trip);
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
    assert.equal((await grants()).length,1);
    await page.goto(base + "/?vista=mis-viajes");
    await page.getByText("Menú", {exact:true}).click();
    await page.getByRole("button", {name:"Asistentes",exact:true}).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByText("OAuth · lector").waitFor();
    await dialog.getByRole("button", {name:"Revocar"}).click();
    await dialog.getByText("OAuth · lector").waitFor({state:"detached"});
    assert.deepEqual(await grants(), []);
    console.log("OAuth · consentimiento explícito, viaje único y revocación desde el menú móvil.");
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch(e => {console.error(e);process.exitCode=1;});
