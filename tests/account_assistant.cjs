const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");

async function checkPersonalAssistant({ page, config, trip, api }) {
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const redirect = config.assistant;
  const existing = (await api(page, "/api/credentials")).body.credentials.map(c => c.id).sort();
  const marker = (await api(page, "/api/session")).body.viewSession;
  assert.ok(marker);
  assert.equal((await api(page, "/api/session", {})).body.trips.length, 2);
  await page.locator(".trip-menu summary").click();
  await button(page, "Asistentes").click();
  const guide = page.locator(".setup-guide");
  await guide.getByRole("button", { name: /^Otro asistente/ }).click();
  await guide.getByLabel("Nombre para reconocerlo").fill("Agenda privada");
  await guide.getByLabel("Dirección de retorno exacta").fill(redirect);
  await guide.getByRole("checkbox").check();
  await button(guide, "Registrar y ver configuración").click();
  const client = await guide.getByRole("textbox", { name: /Identificador público/ }).inputValue();
  assert.match(client, /^personal:/);
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(24).toString("base64url");
  const common = { client_id: client, redirect_uri: redirect, resource: config.app + "/mcp" };
  const query = new URLSearchParams({
    ...common, response_type: "code", state, scope: "read", code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const auth = await page.context().newPage();
  auth.setDefaultTimeout(15000);
  await auth.goto(config.app + "/oauth/authorize?" + query);
  await auth.getByText("Agenda privada", { exact: true }).waitFor();
  await auth.getByLabel("Viaje", { exact: true }).selectOption(trip);
  const account = auth.waitForRequest(req => {
    const url = new URL(req.url());
    return url.origin + url.pathname === config.issuer + "/oauth/authorize";
  });
  await button(auth, "Permitir durante una hora").click();
  await account;
  const approve = auth.getByRole("button", { name: /Continue to TripPanel/ });
  await Promise.race([approve.waitFor(), auth.waitForURL(redirect + "**")]);
  if (await approve.isVisible()) await approve.click();
  await auth.waitForURL(redirect + "**");
  const result = new URL(auth.url()).searchParams;
  assert.ok(result.get("code") && result.get("state") === state && result.get("iss") === config.app);
  await auth.close();
  await page.bringToFront();
  // Use the browser's isolated DNS and CA, but never its session cookies, for the MCP client.
  const token = await page.evaluate(async form => {
    const response = await fetch("/oauth/token", {
      method: "POST", credentials: "omit", body: new URLSearchParams(form),
    });
    if (!response.ok) throw new Error("Canje fallido");
    return response.json();
  }, { ...common, grant_type: "authorization_code", code: result.get("code"), code_verifier: verifier });
  assert.equal(token.scope, "read");
  assert.equal(token.expires_in, 3600);
  assert.ok(token.access_token && !token.refresh_token);
  const list = () => page.evaluate(async bearer => {
    const response = await fetch("/mcp", {
      method: "POST", credentials: "omit",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer " + bearer },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_trips", arguments: {} } }),
    });
    if (!response.ok) return response.status;
    return (await response.json()).result.structuredContent.trips.map(t => t.id);
  }, token.access_token);
  assert.deepEqual(await list(), [trip]);
  await button(guide, "Comprobar conexión").click();
  await guide.getByText(/Conexión verificada/).waitFor();
  await button(guide, "Eliminar asistente").click();
  await button(guide, "Eliminar y revocar").click();
  await guide.getByText(/Asistente eliminado/).waitFor();
  assert.equal(await list(), 401);
  const after = (await api(page, "/api/credentials")).body;
  assert.deepEqual(after.personalClients, []);
  assert.deepEqual(after.credentials.map(c => c.id).sort(), existing);
  assert.equal((await api(page, "/api/session")).body.viewSession, marker);
  console.log("Account por HTTPS · registro personal, PKCE, lectura de un solo viaje de dos, verificación y retirada con HTTP 401.");
}
module.exports = { checkPersonalAssistant };
