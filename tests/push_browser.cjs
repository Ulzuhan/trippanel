const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function run(base) {
  const browser = await chromium.launch({channel: "chromium"});
  try {
    const context = await browser.newContext();
    await context.grantPermissions(["notifications"], {origin:base});
    await context.addInitScript(() => {
      window.subscribeCount = 0;
      let current;
      PushManager.prototype.getSubscription = async () => current || null;
      PushManager.prototype.subscribe = async function(options) {
        if (!navigator.userActivation.isActive || !options.userVisibleOnly) throw new Error("Falta el gesto del viajero");
        window.subscribeCount++;
        if (window.rejectPush) throw new DOMException("User denied push permission", "NotAllowedError");
        const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
        const pair = await crypto.subtle.generateKey({ name:"ECDH", namedCurve:"P-256" }, true, ["deriveBits"]);
        const key = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
        const endpoint = "https://fcm.googleapis.com/fcm/send/browser-" + crypto.randomUUID();
        const keys = { p256dh:b64(key), auth:b64(crypto.getRandomValues(new Uint8Array(16))) };
        current = { endpoint, options: { applicationServerKey: options.applicationServerKey.buffer },
          toJSON: () => ({ endpoint, keys }) };
        return current;
      };
    });
    const page = await context.newPage();
    let saves = 0;
    page.on("request", req => {
      if (req.url().endsWith("/device-push") && req.postDataJSON()?.action === "save") saves++;
    });
    page.on("pageerror", error => console.error(error.message));
    const client = await context.newCDPSession(page);
    let registration;
    client.on("ServiceWorker.workerRegistrationUpdated", event => {
      for (const r of event.registrations) if (r.scopeURL === base + "/") registration = r.registrationId;
    });
    await client.send("ServiceWorker.enable");
    const button = name => page.getByRole("button", { name, exact:true });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await page.waitForURL(url => url.searchParams.has("viaje"));
    const trip = new URL(page.url()).searchParams.get("viaje");
    await button("Viaje").click();
    await page.getByText("Preferencias e integraciones", { exact: true }).click();
    await button("Avisos en este dispositivo").click();
    await button("Activar en este dispositivo").waitFor({timeout:5000}).catch(async error => {
      console.error(await page.locator("#dialog-body, #feedback").allTextContents());
      throw error;
    });
    assert.equal(await page.evaluate(() => window.subscribeCount), 0);
    await page.getByLabel("Antelación").selectOption("30");
    await page.getByRole("checkbox", { name: "Tren", exact: true }).uncheck();
    await page.evaluate(() => { window.rejectPush = true; });
    await button("Activar en este dispositivo").click();
    await page.getByRole("alert").filter({hasText:"El dispositivo no ha confirmado el alta."}).waitFor();
    const {targetInfo} = await client.send("Target.getTargetInfo");
    const permission = {permission:{name:"notifications"}, origin:base, browserContextId:targetInfo.browserContextId};
    await client.send("Browser.setPermission", {...permission, setting:"denied"});
    assert.equal(await page.evaluate(() => Notification.permission), "denied");
    await button("Activar en este dispositivo").click();
    await page.getByRole("alert").filter({hasText:"Este dispositivo bloquea los avisos de TripPanel."}).waitFor();
    assert.equal(saves, 0);
    await client.send("Browser.setPermission", {...permission, setting:"granted"});
    await page.evaluate(() => { window.rejectPush = false; });
    await button("Activar en este dispositivo").click();
    await page.getByText("Preferencias guardadas para este dispositivo.").waitFor();
    assert.equal(saves, 1);
    await button("Avisos en este dispositivo").click();
    await button("Guardar preferencias").waitFor();
    assert.equal(await page.getByLabel("Antelación").inputValue(), "30");
    assert.equal(await page.getByRole("checkbox", {name:"Tren", exact:true}).isChecked(), false);
    assert.equal(await page.evaluate(() => window.subscribeCount), 3);
    assert.ok(registration);
    const id = "c".repeat(32);
    await client.send("ServiceWorker.deliverPushMessage", {origin:base, registrationId:registration,
      data: JSON.stringify({ kind:"change", trip, id })});
    const shown = await page.waitForFunction(async tag => {
      const registration = await navigator.serviceWorker.ready;
      const [notification] = await registration.getNotifications({ tag });
      return notification && { title: notification.title, path: notification.data.path, body: notification.body };
    }, id);
    const note = await shown.jsonValue();
    await shown.dispose();
    assert.equal(note.title, "Cambio confirmado en TripPanel");
    assert.equal(note.body, "Abre Cambios para consultar tu reserva.");
    await button("Desactivar en este viaje").click();
    await button("Avisos en este dispositivo").click();
    await button("Activar en este dispositivo").waitFor();
    assert.equal(note.path, "/?viaje=" + trip + "&vista=cambios");
    await page.goto(base + note.path);
    await page.getByRole("button", {name:"Cambios", exact:true}).waitFor();
    assert.equal(await button("Cambios").getAttribute("aria-current"), "page");
    console.log("Web Push · alta voluntaria, filtros, baja y notificación del worker en Chromium");
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
