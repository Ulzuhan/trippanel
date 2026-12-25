const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright");
const { checkCalendarMail } = require("./account_calendar_mail.cjs");
const { checkPersonalAssistant } = require("./account_assistant.cjs");
const { checkTripAccess } = require("./trip_access.cjs");

const config = JSON.parse(fs.readFileSync(0, "utf8"));
const requestAccess = /^(?:Ask for access|Request access|Solicitar acceso)(?: →)?$/;
const continueTo = /^(?:Continue to|Continuar en) TripPanel/;
const button = (page, name) => page.getByRole("button", { name, exact: true });
let step = "arranque";
let navigation = "";
async function run() {
  const hosts = [config.app, config.portal, config.issuer, config.site, config.assistant].filter(Boolean).map(url => new URL(url).hostname);
  const rules = hosts.map(host => "MAP " + host + " 127.0.0.1:" + config.edgePort);
  const args = ["--no-proxy-server", "--disable-background-networking", "--host-resolver-rules=" + [...rules, "MAP * ~NOTFOUND"].join(", ")];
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
      await page.getByLabel(/^(?:Email(?: address)?|Correo electrónico)$/).fill(config.people[actor]);
      await page.getByLabel(/^(?:Password|Contraseña)$/).fill(config.password);
      await page.getByRole("button", { name: /Sign in|Iniciar sesión/ }).click();
    }
    // Public navigation opens the workspace. Creation is a separate
    // deliberate action. Only a granted account gets an SSO hint.
    const labels = {
      en: ["Open TripPanel", "Try the demo", "Example trip to the Philippines"],
      es: ["Abrir TripPanel", "Probar la demo", "Viaje ficticio de Filipinas"],
      fr: ["Ouvrir TripPanel", "Essayer la démo", "Voyage fictif aux Philippines"],
      de: ["TripPanel öffnen", "Demo starten", "Beispielreise auf die Philippinen"],
    };
    async function catalog(page, access, lang = "es") {
      const base = config.site + (lang === "en" ? "" : "/" + lang) + "/projects/";
      const response = await page.goto(base);
      assert.equal(response.status(), 200);
      assert.ok(response.headers()["content-security-policy"]);
      assert.equal(response.headers()["x-content-type-options"], "nosniff");
      await page.getByRole("heading", { name: "TripPanel", exact: true }).getByRole("link").click();
      assert.equal(page.url(), base + "trippanel/");
      assert.equal(await page.locator("html").getAttribute("lang"), lang);
      if (access) {
        await page.locator("[data-session] .who summary").waitFor();
        const session = await page.evaluate(async portal => {
          const response = await fetch(portal + "/api/session", { credentials: "include", cache: "no-store" });
          return response.json();
        }, config.portal);
        assert.equal(session.signed_in, true);
        for (const list of ["granted", "pending"]) {
          assert.equal((session[list] || []).includes(new URL(config.app).host), list === access);
        }
      }
      const open = page.getByRole("link", { name: labels[lang][0], exact: true });
      const expected = new URL(config.app);
      if (lang !== "en") expected.searchParams.set("lang", lang);
      if (access === "granted") expected.searchParams.set("sso", "1");
      assert.equal(new URL(await open.getAttribute("href")).href, expected.href);
      return open;
    }
    async function sampleTrip(page, lang = "es") {
      const link = page.getByRole("link", { name: labels[lang][1], exact: true });
      const target = config.app + "/demo?lang=" + lang;
      assert.equal(await link.getAttribute("href"), target);
      await link.click();
      await page.getByText(labels[lang][2], { exact: true }).waitFor();
      assert.equal(page.url(), target);
      assert.equal(await page.locator("html").getAttribute("lang"), lang);
      assert.ok(!(await page.context().cookies(config.app)).some(cookie => cookie.name === "__Host-tp_account"));
    }
    async function inSpanish(page) {
      if (await page.locator("html").getAttribute("lang") === "es") return;
      await page.locator(".kn-languages summary").click();
      await page.locator('.kn-languages a[lang="es"]').click();
      await page.locator('html[lang="es"]').waitFor();
    }
    async function createTrip(page, name, traveler) {
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Nombre del viaje").fill(name);
      await dialog.getByLabel("Tu nombre").fill(traveler);
      await dialog.getByLabel("Fecha de inicio").fill("2027-02-06");
      await dialog.getByLabel("Zona horaria").fill("Asia/Manila");
      await button(dialog, "Crear viaje").click();
      await page.getByRole("heading", { name, exact: true }).waitFor();
      const id = new URL(page.url()).searchParams.get("viaje");
      assert.ok(id);
      return id;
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
      if (config.site && start === config.site) {
        const open = await catalog(page);
        await open.click();
        await button(page, "Crear viaje").click();
      } else {
        await page.goto(start);
        if (!start.includes("?crear=1")) await button(page, "Entrar con Account").click();
      }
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
      if (consent) await page.getByRole("button", { name: continueTo }).click();
      await page.waitForURL(url => url.origin === config.app && url.pathname === "/");
      const cookies = await page.context().cookies(config.app);
      const session = cookies.find(c => c.name === "__Host-tp_account");
      assert.ok(session && session.domain === new URL(config.app).hostname &&
        session.path === "/" && session.secure && session.httpOnly && session.sameSite === "Lax");
    }

    if (config.revoked) {
      const returning = await profile();
      await enter(returning, "owner", config.site || config.app + "/?crear=1", { denied: true });
      await returning.goto(config.app);
      assert.equal((await api(returning, "/api/session", {})).body.authenticated, false);
      if (config.site) {
        await catalog(returning, "revoked");
        await sampleTrip(returning);
      }
      console.log("La baja del grupo impide un nuevo acceso de la cuenta con consentimiento anterior.");
      return;
    }
    if (config.site) {
      for (const lang of Object.keys(labels)) {
        step = "ficha y demo públicas · " + lang;
        const visitor = await profile();
        await catalog(visitor, null, lang);
        await sampleTrip(visitor, lang);
        await visitor.context().close();
      }
      console.log("Ficha y demo por HTTPS · en, es, fr y de.");
    }
    const owner = await profile();
    await enter(owner, "owner", config.site || config.app + "/?crear=1");
    step = "crear el viaje e invitar desde el móvil";
    const dialog = owner.getByRole("dialog");
    const id = await createTrip(owner, "Filipinas compartidas", "Alex");
    await button(owner, "Invitar a una persona").click();
    await dialog.getByLabel("Nombre", { exact: true }).fill("Noa");
    await dialog.getByLabel("Permiso").selectOption("viewer");
    await button(dialog, "Generar invitación").click();
    const invite = await dialog.locator("input[readonly]").inputValue();
    assert.ok(invite.startsWith(config.app + "/#invite="));

    const guest = await profile();
    await enter(guest, "guest", config.site || invite, { denied: true });
    step = "solicitar la primera herramienta y esperar la aprobación";
    await guest.getByRole("button", { name: requestAccess }).click();
    await guest.getByText(/^(?:Waiting for approval|Pendiente de aprobación)$/).waitFor();
    await guest.reload();
    await guest.getByText(/^(?:Waiting for approval|Pendiente de aprobación)$/).waitFor();
    assert.equal(await guest.getByRole("button", { name: requestAccess }).or(guest.getByRole("button", { name: continueTo })).count(), 0);
    await guest.goto(config.app);
    assert.equal((await api(guest, "/api/session", {})).body.authenticated, false);
    if (config.site) {
      await catalog(guest, "pending");
      await sampleTrip(guest);
    }

    step = "aprobar la primera solicitud desde el panel de Account";
    const reviewer = await profile();
    await reviewer.goto(config.portal + "/admin");
    await credentials(reviewer, "reviewer");
    const request = reviewer.locator("tr").filter({ hasText: config.people.guest })
      .filter({ has: reviewer.getByText("trippanel", { exact: true }) });
    await button(request, "Approve").click();
    await reviewer.getByText(/Nothing pending/).waitFor();
    await reviewer.context().close();

    const approved = config.site ? guest : await profile();
    if (config.site) {
      const open = await catalog(approved, "granted");
      await open.click();
      await finishLogin(approved);
      await button(approved, "Crear viaje").click();
    } else {
      await enter(approved, "guest", config.app + "/?crear=1");
    }
    step = "abrir la creación tras la aprobación y comprobar los viajes accesibles";
    await approved.getByRole("dialog").getByLabel("Nombre del viaje").waitFor();
    const session = await api(approved, "/api/session", {});
    assert.equal(session.body.authenticated, true);
    assert.deepEqual(session.body.trips, []);
    assert.equal((await api(approved, "/api/trips/" + id)).status, 404);
    if (config.site) {
      const own = await createTrip(approved, "Primer viaje de Luz", "Luz");
      await approved.context().clearCookies({ name: "__Host-tp_account" });
      const reopen = await catalog(approved, "granted");
      await reopen.click();
      await approved.getByRole("heading", { name: "Primer viaje de Luz", exact: true }).waitFor();
      assert.equal(await approved.getByRole("dialog").count(), 0);
      const resumed = await api(approved, "/api/session", {});
      assert.deepEqual(resumed.body.trips.map(trip => trip.id), [own]);
      console.log("Catálogo por HTTPS · demo pública, solicitud pendiente, aprobación, creación y regreso con Account.");
    }
    await approved.context().close();

    const reader = await profile();
    await enter(reader, "reader", invite, { denied: true });
    step = "pedir TripPanel como segunda herramienta y continuar con la invitación";
    await reader.getByRole("button", { name: requestAccess }).click();
    await finishLogin(reader);
    step = "canjear la invitación y comprobar el rol";
    await reader.getByRole("heading", { name: "Filipinas compartidas" }).waitFor();
    await inSpanish(reader);
    const view = await api(reader, "/api/trips/" + id);
    assert.equal(view.status, 200);
    assert.equal(view.body.members.find(m => m.id === view.body.me).role, "viewer");
    assert.equal((await api(reader, "/api/join", { token: new URLSearchParams(new URL(invite).hash.slice(1)).get("invite") })).status, 404);
    assert.equal(await button(reader, "Invitar a una persona").count(), 0);

    const second = await profile();
    step = "abrir TripPanel desde la herramienta concedida en Account";
    await second.goto(config.portal + "/entrar");
    await credentials(second, "owner");
    const launch = second.locator('main a[href="' + config.app + '/?sso=1"]');
    assert.ok(!(await second.context().cookies(config.app)).some(cookie => cookie.name === "__Host-tp_account"));
    await launch.click();
    step = "recuperar el viaje y cerrar solo la primera sesión";
    await second.getByRole("heading", { name: "Filipinas compartidas" }).waitFor();
    await inSpanish(second);
    assert.equal(new URL(second.url()).searchParams.get("viaje"), id);
    assert.equal(new URL(second.url()).searchParams.has("sso"), false);
    await button(dialog, "Cerrar").click();
    step = "importar el vuelo y aprobar el correo desde el segundo dispositivo";
    await checkCalendarMail({ owner, second, reader, trip: id, api });
    step = "cerrar el detalle de la reserva en las pestañas del primer dispositivo";
    const ticket = await owner.context().newPage();
    await ticket.goto(owner.url());
    await button(ticket, "Viaje").click();
    await button(ticket, "Reservas y billetes").click();
    const finder = ticket.getByRole("dialog");
    await finder.getByRole("searchbox").fill("FICT-PORTAL");
    await finder.getByRole("button", { name: /^Ver reserva · / }).click();
    await finder.getByText("FICT-PORTAL", { exact: true }).waitFor();
    await owner.locator(".trip-menu summary").click();
    await button(owner, "Cerrar sesión").click();
    await button(owner, "Entrar con Account").waitFor();
    await button(ticket, "Entrar con Account").waitFor();
    assert.equal(await ticket.locator("#dialog-body").textContent(), "");
    await ticket.close();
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
    step = "comprobar el viaje y la pestaña del aviso";
    await reminder.getByRole("heading", { name: "Cambios", exact: true, level: 1 }).waitFor();
    assert.equal((await reminder.locator(".tp-heading .meta").innerText()).trim(), "Filipinas compartidas");
    assert.equal(await reminder.getByRole("combobox", { name: "Mis viajes", exact: true }).inputValue(), id);
    assert.equal(await button(reminder, "Cambios").getAttribute("aria-current"), "page");
    assert.equal(new URL(reminder.url()).searchParams.get("viaje"), id);
    step = "conectar un asistente personal con Account y retirar su acceso";
    await inSpanish(reminder);
    await checkPersonalAssistant({ page: reminder, config, trip: id, api });
    step = "permisos del viaje y sus documentos";
    await checkTripAccess({ owner: second, reader, trip: id, api });
    console.log("Account y GoTrue por HTTPS · primera herramienta aprobada en /admin, segunda concedida al solicitarla, " +
      "creación, invitación de lectura y acceso desde dos dispositivos.");
  } finally { await browser.close(); }
}
run().catch(error => {
  // Browser errors can contain callback URLs. Report only the failed step and assertion location.
  const location = String(error.stack).split("\n").find(s => /(?:account_(portal_browser|calendar_mail|assistant)|trip_access)\.cjs:\d+:\d+/.test(s));
  console.error("Falló " + step + " · " + navigation + (location ? " " + location.trim() : ""));
  process.exitCode = 1;
});
