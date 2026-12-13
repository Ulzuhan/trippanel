// Ensayo manual contra el servidor temporal de tests/web_browser.py. No toca viajes reales.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { chromium, webkit } = require("playwright");

const base = process.argv[2];
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const engine = process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium;
const fixture = readFileSync(path.join(__dirname, "../fixtures/billete-ferry.pdf"));
const trailer = fixture.lastIndexOf("startxref");
assert.ok(trailer > 0);

function ticket(n) {
  // Comentarios deterministas antes de startxref. Conservan los offsets del PDF y simulan ~256 KiB.
  const extra = createHash("shake256", { outputLength: 192 * 1024 }).update(String(n)).digest("base64");
  const comments = Buffer.from(extra.replace(/.{128}/g, "%$&\n"));
  return Buffer.concat([fixture.subarray(0, trailer), comments, fixture.subarray(trailer)]).toString("base64");
}

async function seed(page, count, files) {
  async function post(url, data) {
    const r = await page.request.post(base + url, { data });
    if (!r.ok()) throw Error(await r.text());
    return r.json();
  }
  await post("/api/session", {});
  const trip = await post("/api/trips", { title: "Trenes de prueba", name: "Alex", date: "2027-02-01", timezone: "UTC" });
  const api = "/api/trips/" + trip.id;
  const { me } = await (await page.request.get(base + api)).json();
  const legs = Array.from({length: count}, (_, i) => ({
    kind: "train", travelers: [me], trainNumber: "T-" + String(i).padStart(4, "0"),
    from: "Estación " + i, to: "Estación " + (i + 1),
    date: new Date(Date.UTC(2027, 1, 1 + Math.floor(i / 4))).toISOString().slice(0, 10),
    depart: String(8 + (i % 4) * 3).padStart(2, "0") + ":00",
    arrive: String(9 + (i % 4) * 3).padStart(2, "0") + ":00",
  }));
  const docs = [];
  for (let i = 0; i < count; i += 4) {
    const { id } = await post(api + "/bookings", {
      ...legs[i], additionalLegs: legs.slice(i + 1, i + 4), locator: "FICT-" + i,
    });
    if (docs.length < files) {
      const doc = await post(api + "/documents", {
        booking: id, travelers: [], requestId: "doc-" + i, name: "billete-" + i + ".pdf", file: ticket(i),
      });
      docs.push(doc.id);
    }
  }
  assert.equal(docs.length, files);
  return { api, trip: trip.id, docs, target: legs.at(-1).trainNumber };
}

async function measure(page, count, files) {
  const args = await seed(page, count, files);
  await page.clock.setFixedTime(new Date("2027-02-01T07:30:00Z"));
  await page.goto(base + "/?viaje=" + args.trip);
  await page.locator('button[data-action="directory"]').first().waitFor();
  const result = await page.evaluate(async ({ api, docs, target }) => {
    const times = { api: [], ticket: [], zip: [], open: [], broad: [], exact: [] };
    const sizes = {};
    async function download(key, uri) {
      const start = performance.now();
      const response = await fetch(api + uri);
      if (!response.ok) throw Error(await response.text());
      const body = await response.arrayBuffer();
      times[key].push(performance.now() - start);
      sizes[key] = body.byteLength;
      return body;
    }
    const params = new URLSearchParams(docs.map(id => ["doc", id]));
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    let visible, matched, actualDocs, broad;
    for (let attempt = 0; attempt < 8; attempt++) {
      const raw = new TextDecoder().decode(await download("api", "?drafts=first"));
      if (raw.includes("JVBERi0xLjQ") || raw.includes("%PDF-1.4")) throw Error("La API ha incluido un PDF");
      const data = JSON.parse(raw);
      actualDocs = data.bookings.flatMap(b => b.private?.documents || []).length;
      await download("ticket", "/documents/" + docs[0] + "?open=1");
      if (attempt < 4) await download("zip", "/offline.zip?" + params);
      await frame();
      const start = performance.now();
      document.querySelector('button[data-action="directory"]').click();
      const list = document.querySelector(".directory-results");
      // Forzar layout para contar el coste de construir y disponer los resultados.
      void list.offsetHeight;
      times.open.push(performance.now() - start);
      visible = list.childElementCount;
      const field = document.querySelector('#booking-directory input[type="search"]');
      for (const [key, term] of [["broad", "estacion"], ["exact", target]]) {
        await frame();
        field.value = term;
        const before = performance.now();
        field.dispatchEvent(new Event("input", {bubbles: true}));
        void list.offsetHeight;
        times[key].push(performance.now() - before);
        if (key === "broad") broad = list.childElementCount;
      }
      matched = list.childElementCount;
      document.querySelector('dialog button[data-action="close"]').click();
    }
    return { visible, broad, matched, actualDocs, times, sizes };
  }, args);
  assert.equal(result.actualDocs, files);
  assert.equal(result.visible, count);
  assert.equal(result.broad, count);
  assert.equal(result.matched, 1);
  assert.ok(result.sizes.ticket > 256 * 1024 && result.sizes.zip > files * 150 * 1024);
  for (const [key, samples] of Object.entries(result.times)) {
    const sorted = samples.slice(1).sort((a, b) => a - b);
    result.times[key] = { median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) };
  }
  console.log(JSON.stringify({ browser: engine.name(), count, files, ...result }, (_, n) =>
    typeof n === "number" ? Math.round(n * 10) / 10 : n));
}

(async () => {
  const browser = await engine.launch();
  try {
    console.log(engine.name(), browser.version(), "· ms, bytes");
    for (const [count, docs] of [[12, 2], [320, 32]]) {
      const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true, timezoneId: "UTC" });
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      await measure(page, count, docs);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
