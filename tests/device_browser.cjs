const { chromium, webkit } = require("playwright");
const assert = require("node:assert/strict");
const base = process.argv[2];
const engine = process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium;
const secret = "ONLY IN THE TEST BROWSER";
async function storage(page) {
  return page.evaluate(async () => {
    const all = await caches.keys(),
      paths = [];
    for (const name of all) {
      if (!name.startsWith("trippanel-travel-v1:")) continue;
      for (const r of await (await caches.open(name)).keys()) paths.push(new URL(r.url).pathname);
    }
    const db = await new Promise((ok, fail) => {
      const q = indexedDB.open("trippanel-travel");
      q.onsuccess = () => ok(q.result);
      q.onerror = () => fail(q.error);
    });
    const [profiles, packs, files] = await Promise.all(
      ["profile", "packs", "files"].map(
        (name) =>
          new Promise((ok, fail) => {
            const q = db.transaction(name).objectStore(name).getAll();
            q.onsuccess = () => ok(q.result);
            q.onerror = () => fail(q.error);
          }),
      ),
    );
    db.close();
    return {
      paths: paths.sort(),
      profiles: profiles.length,
      blocked: profiles[0]?.blocked || false,
      records: packs.length,
      files: files.length,
      serial: packs[0]?.serial,
      drafts: packs[0]?.drafts,
      sealed:
        files.every((f) => f.bytes instanceof ArrayBuffer && f.iv.byteLength === 12) &&
        packs.every((p) => p.data.bytes instanceof ArrayBuffer && p.data.iv.byteLength === 12),
      exposed: /ONLY IN THE TEST|FICT-A7|Filipinas|Tagbilaran|shared134|PRIVATE_REASON/.test(
        JSON.stringify([packs, profiles, files, localStorage, sessionStorage]),
      ),
    };
  });
}
async function run(browser) {
  const page = await browser.newPage({
    viewport: { width: 360, height: 812 },
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(11000);
  const context = page.context(),
    sam = await browser.newContext(),
    errors = [];
  const call = async (p, path, data = {}) => {
    const r = await p.request.post(base + path, { data });
    if (!r.ok()) throw Error(path + " · " + r.status() + " " + (await r.text()).slice(0, 128));
    return r.json();
  };
  const main = (path, data) => call(page, path, data);
  await main("/api/session");
  await call(sam, "/api/session");
  const { id } = await main("/api/demo");
  const route = "/api/trips/" + id,
    root = base + "/?viaje=" + id + "&lang=es&vista=billetes";
  await call(sam, "/api/join", await main(route + "/invite", { member: "sam" }));
  const backup = await context.storageState();
  const owner = await browser.newContext({ storageState: backup });
  const get = async () => (await owner.request.get(base + route, { failOnStatusCode: true })).json();
  const remote = async (time) => {
    const proposal = await call(owner, route + "/proposals", { booking: "ferry-a", time, reason: "Ferry" });
    const pending = (await get()).changes.find(
      (c) => c.status === "pending" && c.booking === "ferry-a" && c.kind === "proposal",
    );
    await call(owner, route + "/changes/" + (pending?.id || proposal.id) + "/approve", {});
  };
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (r.url().includes(encodeURIComponent(secret)) || r.postData()?.includes(secret))
      errors.push("passphrase left the device");
  });
  const click = (s) => page.locator(s).first().click();
  const file = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 160;
    canvas.height = 90;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "teal";
    ctx.fillRect(0, 0, 160, 90);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  const upload = await call(sam, route + "/documents", {
    booking: "ferry-a",
    requestId: "shared-134",
    name: "shared134.png",
    travelers: ["alex"],
    file,
  });
  const start = async () => {
    await page.goto(root);
    await click('[data-action="offline"]');
    await click("[data-device-save]");
    await page.locator("[data-phrase]").fill(secret);
  };
  await start();
  await page.locator("[data-repeat]").fill("different secret");
  await click("[data-prepare]");
  await page.locator(".tp-save [role=alert]").waitFor();
  assert.equal((await storage(page)).records, 0);
  await page.locator("[data-repeat]").fill(secret);
  for (const checkbox of await page.locator("[data-ticket]").all()) await checkbox.check();
  await click("[data-prepare]");
  await page.locator(".tp-open-local").waitFor({ timeout: 30000 });
  const before = await storage(page);
  assert.equal(before.records, 1);
  assert.equal(before.files, 3);
  assert.ok(before.sealed && !before.exposed);
  assert.deepEqual(
    before.paths,
    [
      "/device.html",
      "/device-start.js",
      "/device.js",
      "/device.css",
      "/device-pdf.mjs",
      "/device-pdf-worker.mjs",
      "/app-icon.png",
      "/app.webmanifest",
      "/land.json",
      "/fonts/sofia-sans-latin.woff2",
      "/fonts/sofia-sans-latin-ext.woff2",
      "/kc/spacegrotesk-700.woff2",
    ].sort(),
  );

  // The browser loses a document halfway through a refresh. The whole old copy must survive.
  await start();
  await click("[data-prepare]");
  await page.locator(".tp-choose").waitFor();
  assert.equal(await page.locator("[data-ticket]:checked").count(), 3);
  // Intercept at the page boundary, including in WebKit where the service
  // worker may prevent Playwright from observing a routed request.
  await page.evaluate(() => {
    const fetchFile = window.fetch.bind(window);
    window.downloadAttempts = 0;
    window.fetch = (url, init) => {
      if (String(url).includes("/documents/") && ++window.downloadAttempts === 2) {
        window.fetch = fetchFile;
        return Promise.reject(new TypeError("Offline"));
      }
      return fetchFile(url, init);
    };
  });
  await click("[data-prepare]");
  await page.locator(".tp-save [role=alert]").waitFor();
  assert.equal(await page.evaluate(() => window.downloadAttempts), 2);
  assert.equal((await storage(page)).serial, before.serial);
  await click(".tp-save [data-prepare]");
  await page.locator(".tp-open-local").waitFor({ timeout: 30000 });
  assert.notEqual((await storage(page)).serial, before.serial);
  const gate = async (pass = secret) => {
    await page.locator(".dv-gate input").fill(pass);
    await click("[data-unlock]");
    if (pass === secret) await page.locator(".dv-trip").waitFor();
    else await page.locator(".dv-gate [role=alert]").waitFor();
  };
  const tab = (name) => click('[data-view="' + name + '"]');
  await context.setOffline(true);
  await page.goto(base + "/");
  await gate("incorrect");
  assert.doesNotMatch(await page.locator("body").innerText(), /Filipinas|Tagbilaran|shared134/);
  await gate();
  await tab("map");
  await page.locator(".dv-pin").first().waitFor();
  await click(".dv-pin");
  await page.locator(".dv-point").waitFor();
  await tab("tickets");
  for (const type of ["PDF", "PNG"]) {
    await page.locator(".dv-ticket").filter({ hasText: type }).first().click();
    const img = page.locator(".dv-ticket-stage canvas");
    await img.waitFor({ timeout: 18000 });
    assert.ok(await img.evaluate((el) => el.width > 80 && el.height > 40));
    await click(".dv-sheet-head button");
  }
  await tab("agenda");
  const ferry = page.locator(".dv-event").filter({ hasText: "Tagbilaran → Cebú" }).first();
  await ferry.locator("button.quiet").click();
  await page.locator(".dv-form [name=time]").fill("09:20");
  await page.locator(".dv-form [name=reason]").fill("PRIVATE_REASON");
  await click(".dv-form .primary");
  await page.locator(".dv-draft").waitFor();
  assert.equal((await storage(page)).exposed, false);
  assert.equal((await storage(page)).drafts, 1);
  await page.reload();
  await gate();
  await tab("drafts");
  assert.match(await page.locator(".dv-draft").innerText(), /09:20/);
  assert.equal(await page.locator(".dv-draft .primary").isDisabled(), true);

  await remote("09:30");
  await call(sam, route + "/documents/access", {
    booking: "ferry-a",
    requestId: "unshare-134",
    replace: upload.id,
    version: upload.version,
    travelers: [],
  });
  // Reconnect can overlap a visibility or focus check immediately after the
  // copy has been reconciled. Keep the current view in sync with that commit.
  await page.evaluate(() => {
    let updates = 0;
    const focusAfterCommit = () => {
      if (++updates !== 2) return;
      window.removeEventListener("trippanel:device", focusAfterCommit);
      window.dispatchEvent(new Event("focus"));
    };
    window.addEventListener("trippanel:device", focusAfterCommit);
  });
  await context.setOffline(false);
  await page.locator(".dv-status .caution").waitFor();
  await page.waitForFunction(() => document.querySelector("[data-view=tickets] b")?.innerText === "2");
  assert.equal((await storage(page)).files, 2);
  await tab("tickets");
  assert.equal(await page.locator(".dv-ticket").count(), 2);
  assert.doesNotMatch(await page.locator(".dv-layout").innerText(), /shared134/);
  assert.equal(await page.locator(".dv-ticket .caution").count(), 1);
  await tab("drafts");
  await click(".dv-draft .primary");
  const choice = page.locator('.dv-draft [value="file"]');
  await choice.waitFor();
  assert.equal(await page.locator(".dv-draft :checked").count(), 0);
  assert.equal(await page.locator(".dv-draft .primary").isDisabled(), true);
  assert.match(await page.locator(".dv-comparison .live").innerText(), /09:30/);
  await choice.check();
  await remote("09:35");
  await click(".dv-draft .primary");
  await page.locator(".dv-draft [role=alert]").waitFor();
  assert.equal((await storage(page)).drafts, 1);
  await click(".dv-draft .primary");
  await choice.waitFor();
  assert.match(await page.locator(".dv-comparison .live").innerText(), /09:35/);
  assert.equal(await page.locator(".dv-draft :checked").count(), 0);
  await choice.check();
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      const response = await original(url, init);
      if (String(url).endsWith("/proposals/submit") && response.ok) {
        window.fetch = original;
        window.lostReply = true;
        throw new TypeError("Offline");
      }
      return response;
    };
  });
  await click(".dv-draft .primary");
  await page.locator(".dv-draft [role=alert]").waitFor();
  assert.equal((await storage(page)).drafts, 1);
  await click(".dv-draft .primary");
  await page.locator(".dv-stack .dv-empty").waitFor();
  assert.equal(await page.evaluate(() => window.lostReply), true);
  const final = await get();
  assert.equal(final.changes.filter((c) => c.id.startsWith("offline-") && c.status === "pending").length, 1);
  assert.equal(final.bookings.find((b) => b.id === "ferry-a").depart, "09:35");
  assert.equal((await storage(page)).drafts, 0);

  await context.clearCookies();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.locator(".dv-gate").waitFor();
  await page.waitForFunction(() => document.body.innerText.includes("misma cuenta"));
  assert.equal((await storage(page)).blocked, true);
  await context.addCookies(backup.cookies);
  // On an online launch the live trip is preferred to the viewer.
  await page.goto(base + "/?viaje=" + id + "&lang=es");
  await click(".tp-available");
  await page.locator(".dv-gate input").waitFor();
  // Switch identities between the session check and the trip response.
  // Sam can see this trip but has a different device profile.
  await page.evaluate(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (url, init) => {
      if (String(url).includes("?drafts=first")) {
        window.fetch = original;
        await new Promise((resolve) => {
          window.resumeTripCheck = resolve;
        });
      }
      return original(url, init);
    };
  });
  await gate();
  await page.waitForFunction(() => !!window.resumeTripCheck);
  await context.clearCookies();
  await context.addCookies(await sam.cookies());
  await page.evaluate(() => window.resumeTripCheck());
  await page.locator(".dv-gate").waitFor();
  await page.waitForFunction(() => document.body.innerText.includes("Todavía no hay copias"));
  const after = await storage(page);
  assert.equal(after.files + after.records + after.profiles, 0);
  assert.doesNotMatch(await page.locator("body").innerText(), /Filipinas|Tagbilaran|shared134/);
  assert.deepEqual(errors, []);
  console.log(
    engine.name(),
    "· copias atómicas, PDF, PNG, mapa, versiones, reintento sin duplicar, retirada de acceso y cambio de cuenta.",
  );
}
(async () => {
  const b = await engine.launch();
  try {
    await run(b);
  } finally {
    await b.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
