const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright");

const config = JSON.parse(fs.readFileSync(0, "utf8"));
const button = (page, name) => page.getByRole("button", { name, exact: true });
let step = "arranque";
let navigation = "";
async function run() {
  const args = ["--no-proxy-server", "--host-resolver-rules=MAP *.kaicorp.test 127.0.0.1:" + config.edgePort + ", MAP * ~NOTFOUND"];
  // Linux trusts the temporary CA in a dedicated NSS database. On macOS pin only this lab's certificate.
  if (process.platform === "darwin") args.push("--ignore-certificate-errors-spki-list=" + config.pin);
  const browser = await chromium.launch({ args, env: { ...process.env, HOME: config.home,
    XDG_CONFIG_HOME: config.home + "/.config", XDG_DATA_HOME: config.home + "/.local/share" } });
  try {
    async function profile() {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      page.on("response", response => {
        if (response.request().isNavigationRequest()) {
          const url = new URL(response.url());
          navigation = url.hostname + url.pathname + " HTTP " + response.status();
        }
      });
      return page;
    }
    async function api(page, path, data) {
      return page.evaluate(async ({ path, data }) => {
        const response = await fetch(path, data === undefined ? {} : {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
        });
        return { status: response.status, body: await response.json() };
      }, { path, data });
    }
    async function credentials(page, actor) {
      await page.getByLabel("Email", { exact: true }).fill(config.people[actor]);
      await page.getByLabel("Password", { exact: true }).fill(config.password);
      await page.getByRole("button", { name: /Sign in/ }).click();
    }
    async function enter(page, actor, start, { denied = false, consent = true } = {}) {
      step = actor + " · inicio en TripPanel";
      let pkce = false;
      const observed = req => {
        const url = new URL(req.url());
        if (url.origin + url.pathname === config.issuer + "/oauth/authorize") {
          pkce = url.searchParams.get("code_challenge_method") === "S256" &&
            url.searchParams.get("redirect_uri") === config.app + "/api/auth/callback";
        }
      };
      page.on("request", observed);
      await page.goto(start);
      if (!start.includes("?crear=1")) await button(page, "Entrar con Account").click();
      await page.waitForURL(url => url.origin === config.portal && url.pathname === "/entrar");
      assert.ok(pkce);
      page.off("request", observed);
      step = actor + " · identificación";
      const refusal = denied ? page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === config.portal && url.pathname === "/oauth/consent" && response.status() === 403;
      }) : null;
      await credentials(page, actor);
      step = actor + " · consentimiento";
      if (denied) {
        await refusal;
        await page.getByRole("heading", { name: /TripPanel/ }).waitFor();
        assert.equal(new URL(page.url()).origin, config.portal);
        assert.equal(await page.locator('button[value="approve"]').count(), 0);
        return;
      }
      await finishLogin(page, consent);
    }
    async function finishLogin(page, consent = true) {
      if (consent) await page.getByRole("button", { name: /Continue to TripPanel/ }).click();
      await page.waitForURL(url => url.origin === config.app && url.pathname === "/");
      const cookies = await page.context().cookies(config.app);
      const session = cookies.find(c => c.name === "__Host-tp_account");
      assert.ok(session && session.domain === new URL(config.app).hostname &&
        session.path === "/" && session.secure && session.httpOnly && session.sameSite === "Lax");
    }

    if (config.revoked) {
      const returning = await profile();
      await enter(returning, "owner", config.app + "/?crear=1", { denied: true });
      await returning.goto(config.app);
      assert.equal((await api(returning, "/api/session", {})).body.authenticated, false);
      console.log("La baja del grupo impide un nuevo acceso de la cuenta con consentimiento anterior.");
      return;
    }
    const owner = await profile();
    await enter(owner, "owner", config.app + "/?crear=1");
    step = "crear el viaje e invitar desde el móvil";
    const dialog = owner.getByRole("dialog");
    await dialog.getByLabel("Nombre del viaje").fill("Filipinas compartidas");
    await dialog.getByLabel("Tu nombre").fill("Alex");
    await dialog.getByLabel("Fecha de inicio").fill("2027-02-06");
    await dialog.getByLabel("Zona horaria").fill("Asia/Manila");
    await button(dialog, "Crear viaje").click();
    await owner.getByRole("heading", { name: "Filipinas compartidas" }).waitFor();
    const id = new URL(owner.url()).searchParams.get("viaje");
    assert.ok(id);
    await button(owner, "Invitar a una persona").click();
    await dialog.getByLabel("Nombre", { exact: true }).fill("Noa");
    await dialog.getByLabel("Permiso").selectOption("viewer");
    await button(dialog, "Generar invitación").click();
    const invite = await dialog.locator("input[readonly]").inputValue();
    assert.ok(invite.startsWith(config.app + "/#invite="));

    const guest = await profile();
    await enter(guest, "guest", invite, { denied: true });
    step = "solicitar la primera herramienta y esperar la aprobación";
    await guest.getByRole("button", { name: /Ask for access/ }).click();
    await guest.getByText("Waiting for approval", { exact: true }).waitFor();
    await guest.reload();
    await guest.getByText("Waiting for approval", { exact: true }).waitFor();
    assert.equal(await guest.getByRole("button", { name: /Ask for access|Continue to TripPanel/ }).count(), 0);
    await guest.goto(config.app);
    assert.equal((await api(guest, "/api/session", {})).body.authenticated, false);

    step = "aprobar la primera solicitud desde el panel de Account";
    const reviewer = await profile();
    await reviewer.goto(config.portal + "/admin");
    await credentials(reviewer, "reviewer");
    const request = reviewer.locator("tr").filter({ hasText: config.people.guest })
      .filter({ has: reviewer.getByText("trippanel", { exact: true }) });
    await button(request, "Approve").click();
    await reviewer.getByText(/Nothing pending/).waitFor();
    await reviewer.context().close();

    const approved = await profile();
    await enter(approved, "guest", config.app + "/?crear=1");
    step = "abrir la creación tras la aprobación y comprobar los viajes accesibles";
    await approved.getByRole("dialog").getByLabel("Nombre del viaje").waitFor();
    const session = await api(approved, "/api/session", {});
    assert.equal(session.body.authenticated, true);
    assert.deepEqual(session.body.trips, []);
    assert.equal((await api(approved, "/api/trips/" + id)).status, 404);
    await approved.context().close();

    const reader = await profile();
    await enter(reader, "reader", invite, { denied: true });
    step = "pedir TripPanel como segunda herramienta y continuar con la invitación";
    await reader.getByRole("button", { name: /Ask for access/ }).click();
    await finishLogin(reader);
    step = "canjear la invitación y comprobar el rol";
    await reader.getByRole("heading", { name: "Filipinas compartidas" }).waitFor();
    const view = await api(reader, "/api/trips/" + id);
    assert.equal(view.status, 200);
    assert.equal(view.body.members.find(m => m.id === view.body.me).role, "viewer");
    assert.equal((await api(reader, "/api/join", { token: new URLSearchParams(new URL(invite).hash.slice(1)).get("invite") })).status, 404);
    assert.equal(await button(reader, "Invitar a una persona").count(), 0);

    const second = await profile();
    step = "abrir TripPanel desde la herramienta concedida en Account";
    await second.goto(config.portal + "/entrar");
    await credentials(second, "owner");
    const launch = second.locator('a[href="' + config.app + '/?sso=1"]');
    assert.equal((await second.context().cookies(config.app)).length, 0);
    await launch.click();
    step = "recuperar el viaje y cerrar solo la primera sesión";
    await second.getByRole("heading", { name: "Filipinas compartidas" }).waitFor();
    assert.equal(new URL(second.url()).searchParams.get("viaje"), id);
    assert.equal(new URL(second.url()).searchParams.has("sso"), false);
    await button(dialog, "Cerrar").click();
    await button(owner, "Cerrar sesión").click();
    await button(owner, "Entrar con Account").waitFor();
    assert.equal((await api(owner, "/api/session", {})).body.authenticated, false);
    assert.equal((await api(second, "/api/trips/" + id)).status, 200);
    assert.equal((await api(reader, "/api/trips/" + id)).status, 200);
    step = "volver al viaje del aviso después de entrar con Account";
    const other = await api(second, "/api/trips", {
      title: "Otro viaje", name: "Alex", date: "2027-03-01", timezone: "UTC",
    });
    assert.equal(other.status, 200);
    assert.equal((await api(second, "/api/session", {})).body.trips[0].id, other.body.id);
    const reminder = await profile();
    await enter(reminder, "owner", config.app + "/?viaje=" + id + "&vista=cambios", { consent: false });
    await reminder.getByRole("heading", { name: "Filipinas compartidas" }).waitFor();
    assert.equal(await button(reminder, "Cambios").getAttribute("aria-current"), "page");
    assert.equal(new URL(reminder.url()).searchParams.get("viaje"), id);
    console.log("Account y GoTrue por HTTPS · primera herramienta aprobada en /admin, segunda concedida al solicitarla, " +
      "creación, invitación de lectura y acceso desde dos dispositivos.");
  } finally { await browser.close(); }
}
run().catch(error => {
  // Browser errors can contain callback URLs. Report only the failed step and assertion location.
  const location = String(error.stack).split("\n").find(s => /account_portal_browser\.cjs:\d+:\d+/.test(s));
  console.error("Falló " + step + " · " + navigation + (location ? " " + location.trim() : ""));
  process.exitCode = 1;
});
