const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require("playwright");

async function run(base) {
  const sample = JSON.parse(await readFile(path.join(__dirname, "../fixtures/reprogramaciones-es-en.json"), "utf8")).en;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 780 }, isMobile: true });
    const button = name => page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Cambios").click();
    const trip = new URL(page.url()).searchParams.get("viaje");
    const api = base + "/api/trips/" + trip;
    async function importNotice(body) {
      await page.getByRole("button", { name: /^(Importar correo EML|Abrir bandeja)$/ }).click();
      const mail = "From: reservas@operador.example\r\nSubject: " + sample.subject +
        "\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n" + body;
      await dialog.getByLabel("Correo en formato EML").setInputFiles({
        name: "vuelo.eml", mimeType: "message/rfc822", buffer: Buffer.from(mail),
      });
      await button("Importar correo").click();
      await dialog.getByRole("heading", { name: sample.subject }).waitFor();
      if (body.includes("Pasajeros: 2")) {
        await dialog.locator("[data-mail-comparison]").getByText(/Viajeros asignados · 3.*correo · 2/).waitFor();
        await dialog.getByText("Revisa a quién cubre cada servicio. Se conservan ambas fuentes.").waitFor();
      }
      await button("Cerrar").click();
    }
    await importNotice(sample.body + "\n" + sample.offer);
    await page.getByText("Oferta de cambio recibida").waitFor();
    assert.equal(await button("Aprobar cambio").count(), 0);
    await importNotice(sample.body + "\nPasajeros: 2");
    const change = page.locator("article.change").filter({ hasText: "Reprogramación recibida" });
    const diff = (await change.locator(".diff").innerText()).replace(/\s+/g, " ");
    for (const expected of ["Fecha 2027-02-06 → 2027-02-07", "Fecha de llegada — → 2027-02-08",
                             "Salida 15:40 → 23:30", "Llegada — → 01:10", "Vuelo TPF204 → Q7202"]) {
      assert.ok(diff.includes(expected), diff);
    }
    const before = await (await page.request.get(api)).json();
    assert.equal(before.bookings.find(b => b.id === "flight-a").revision, 0);
    await change.getByRole("button", { name: "Aprobar cambio" }).click();
    await page.getByText("Cambio confirmado.", { exact: true }).waitFor();
    const view = await (await page.request.get(api)).json();
    assert.equal(view.notices.length, 1);
    await button("Viaje").click();
    await button("Reservas y billetes").click();
    await dialog.getByRole("searchbox").fill("Q7202");
    await dialog.getByRole("button", { name: "Ver reserva" }).click();
    await dialog.getByText(/8 feb 2027/).waitFor();
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    console.log("Chromium móvil · oferta intacta, cambio completo entre dos fechas y revisión antes de aprobar.");
  } finally { await browser.close(); }
}
run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
