const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");

const mail = [
  "From: reservas@ejemplo.test",
  "Subject: Reprogramación confirmada",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Localizador: FICT-A7",
  "Fecha: 2027-02-06",
  "Vuelo anterior: TPF204",
  "Salida anterior: 15:40",
  "Nueva salida: 13:00",
  "Nuevo vuelo: TPF202",
  "Cierre de equipaje: 12:15",
];

async function run(base) {
  const engine = process.env.TRIPPANEL_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 824 } });
    context.setDefaultTimeout(7000);
    const phone = await context.newPage();
    const desk = await context.newPage();
    await desk.setViewportSize({ width: 1280, height: 914 });
    await phone.goto(base + "/?lang=es");
    await phone.getByRole("button", { name: "Abrir viaje de ejemplo" }).click();
    await phone.getByRole("button", { name: "Cambios", exact: true }).click();
    const trip = new URL(phone.url()).searchParams.get("viaje");
    const endpoint = base + "/api/trips/" + trip;
    const read = async () => (await phone.request.get(endpoint)).json();
    const write = async (path, data = {}) => {
      const response = await phone.request.post(endpoint + path, { data, headers: { Origin: base } });
      assert.equal(response.status(), 200);
      return response.json();
    };
    const [one, two] = await Promise.all(
      ["\n", "\r\n"].map((eol) =>
        write("/mail/import", { file: Buffer.from(mail.join(eol)).toString("base64") }),
      ),
    );
    assert.equal(one.id, two.id);
    assert.equal((await read()).changes.length, 1);
    const alert = await write("/mail/import", {
      alert: "seat-alert",
      file: Buffer.from("From: private@test.example\nSubject: Ventanilla\n\n9F").toString("base64"),
    });
    await phone.reload();
    await desk.goto(phone.url());
    await desk.locator('[data-action="change-alerts"]').click();
    await desk.locator("dialog .tp-pending-notice").waitFor();
    assert.equal(await desk.locator("dialog .tp-alert-item").count(), 0);
    await phone.locator(".tp-mail-quick").click();
    const box = phone.locator("dialog");
    const rows = box.locator(".tp-mail-open");
    await rows.first().waitFor();
    assert.equal(await rows.count(), 2);
    await box.locator('[data-filter="alerts"]').click();
    assert.equal(await rows.first().getAttribute("data-id"), alert.id);
    await box.locator('[data-filter="repeats"]').click();
    const search = box.locator("input[type=search]");
    await search.fill("cebu coron");
    assert.equal(await rows.count(), 1);
    await rows.first().click();
    await box.locator(".tp-receipt-plan").waitFor();
    assert.match(await box.locator(".tp-mail-copy").innerText(), /1 repetición/);
    await box.locator('[data-action="mail"]').click();
    await rows.first().waitFor();
    assert.equal(await search.inputValue(), "cebu coron");
    assert.equal(await box.locator('[data-filter="repeats"]').getAttribute("aria-pressed"), "true");
    assert(await rows.first().evaluate((el) => el === document.activeElement));
    await search.fill("TPF 204");
    await box.locator(".tp-add-mail summary").click();
    const file = box.locator("input[type=file]");
    await file.setInputFiles({
      name: "sin-enviar.eml",
      mimeType: "message/rfc822",
      buffer: Buffer.from(mail.join("\n")),
    });
    const sync = (page) => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    assert.equal((await read()).notices.length, 0);
    await write("/changes/" + one.change_id + "/approve");
    await Promise.all([sync(phone), sync(desk)]);
    await desk.locator("dialog .tp-alert-item").filter({ hasText: "13:00" }).waitFor();
    await rows.first().getByText("Cambio aprobado").waitFor();
    assert.equal(await desk.locator("dialog .tp-pending-notice").count(), 0);
    assert.equal(await desk.locator("dialog .tp-alert-item").count(), 1);
    assert.equal(await search.inputValue(), "TPF 204");
    assert.equal(await file.evaluate((el) => el.files[0]?.name), "sin-enviar.eml");
    await box.locator("[data-form=mail-upload] button.primary").click();
    await box.getByText("Este correo ya estaba en tu bandeja.").waitFor();
    assert.equal(await box.locator(".tp-receipt-plan").count(), 0);
    assert.deepEqual((await read()).notices, [one.change_id]);
    await box.locator("[data-action=close]").click();
    await box.locator(".tp-receipt-top").waitFor({ state: "detached" });
    assert.doesNotMatch(await box.textContent(), /FICT-A7|reservas@/);
    console.log(
      engine.name() + " · dos pestañas, un aviso, búsqueda, fichero pendiente y contenido privado.",
    );
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
