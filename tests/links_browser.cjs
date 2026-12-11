const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true });
    const visits = [];
    for (const site of ["https://reservas.example.test/**", "https://mapas.example.test/**", "https://mail.google.com/**"]) {
      await page.context().route(site, async route => {
        visits.push(route.request().url());
        await route.fulfill({ body: "Ejemplo" });
      });
    }
    const dialog = page.getByRole("dialog");
    const button = name => page.getByRole("button", { name, exact: true });
    const fits = () => dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1);
    const provider = "https://reservas.example.test/estancia/RESERVA-71";
    const checkin = "https://reservas.example.test/check-in/CHECKIN-72";
    const directions = "https://mapas.example.test/casa/LLEGAR-73";
    const mailbox = "https://mail.google.com/mail/u/0/#inbox/BUZON-74";

    async function addStay(place, url, more = {}) {
      await button("Añadir reserva").click();
      await dialog.getByRole("combobox", { name: "Tipo de reserva" }).selectOption("stay");
      await dialog.getByLabel("Lugar de estancia", { exact: true }).fill(place);
      await dialog.getByLabel("Hora de entrada", { exact: true }).fill("15:00");
      await dialog.getByText("Billete, enlace y notas", { exact: true }).click();
      await dialog.getByLabel("Enlace privado de la reserva", { exact: true }).fill(url);
      if (Object.keys(more).length) {
        await dialog.getByText("Más enlaces", { exact: true }).click();
        for (const [label, value] of Object.entries(more)) await dialog.getByLabel(label, { exact: true }).fill(value);
      }
      assert.equal(await fits(), true);
      await button("Guardar reserva").click();
      await dialog.waitFor({ state: "hidden" });
    }
    async function open(place) {
      await button("Reservas y billetes").click();
      await dialog.getByRole("searchbox").fill(place);
      await dialog.getByRole("listitem").filter({ hasText: place }).getByRole("button", { name: "Ver reserva" }).click();
      await dialog.getByRole("heading", { name: new RegExp(place) }).waitFor();
    }
    const links = () => dialog.locator(".actions a[target=_blank]")
      .evaluateAll(anchors => anchors.map(a => [a.textContent, a.getAttribute("href")]));

    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await addStay("Casa Enlaces", provider, { "Enlace de check-in": checkin, "Enlace de cómo llegar": directions });
    await open("Casa Enlaces");
    assert.deepEqual(await links(), [
      ["Abrir enlace de la reserva", provider], ["Hacer el check-in", checkin], ["Cómo llegar", directions],
    ]);
    assert.equal(await fits(), true);
    await button("Cerrar").click();

    // A mailbox link given as the booking link is only the contributor's original source.
    await addStay("Casa Buzón", mailbox);
    await open("Casa Buzón");
    assert.deepEqual(await links(), [["Consultar fuente original (solo tú)", mailbox]]);
    assert.equal(await fits(), true);
    await button("Cerrar").click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(visits, []);
    console.log("Chromium móvil a 360 px · enlaces con etiqueta en su orden y la fuente original solo para quien la aporta.");
  } finally {
    await browser.close();
  }
}

check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
