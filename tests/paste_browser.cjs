const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true });
    const provider = "https://reservas.example.test/billete?ref=FICT-142";
    const visits = [];
    await page.context().route("https://reservas.example.test/**", async (route) => {
      visits.push(route.request().url());
      await route.fulfill({ body: "Reserva de ejemplo" });
    });
    const button = (name) => page.getByRole("button", { name, exact: true });
    const modal = page.getByRole("dialog");
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Añadir reserva").click();
    await button("Importar reservas").click();
    await button("Pegar texto o enlace").click();
    const original = "Ferry\nOrigen: Bohol\nDestino: Leyte\n2027-02-09\nSalida: 10:35\n" +
      "Muelle de salida: Norte\nArrival pier: Sur\nEquipaje incluido: Mochila\n" + provider;
    await modal.getByLabel("Texto de la reserva").fill(original);
    await button("Preparar borrador").click();
    await modal.getByText("Texto pegado").waitFor();
    assert.equal(await modal.getByLabel("Hora de salida", { exact: true }).inputValue(), "10:35");
    assert.equal(await modal.getByLabel("Muelle de llegada").inputValue(), "Sur");
    assert.equal(await modal.getByRole("checkbox", { checked: true }).count(), 0);
    assert.match(await modal.getByRole("status").innerText(), /Viajeros/);
    await modal.getByLabel("Destino").fill("Leyte Sur");
    await modal.getByLabel("Muelle de salida").fill("Norte 3");
    await button("Volver a la importación").click();
    assert.equal(await modal.getByLabel("Texto de la reserva").inputValue(), original);
    await button("Cerrar").click();
    await button("Cambios").click();
    await button("Revisar").click();
    assert.equal(await modal.getByLabel("Destino").inputValue(), "Leyte Sur");
    assert.equal(await modal.getByLabel("Muelle de salida").inputValue(), "Norte 3");
    await modal.getByRole("checkbox", { name: "Alex" }).check();
    assert.equal(await modal.getByRole("status").count(), 0);
    await button("Confirmar y guardar reserva").click();
    await modal.waitFor({ state: "hidden" });
    await button("Reservas y billetes").click();
    await modal.getByRole("searchbox").fill("Norte 3 mochila");
    const reservation = modal.getByRole("listitem").filter({ hasText: "Leyte Sur" });
    await reservation.getByRole("button", { name: "Ver reserva" }).click();
    await modal.getByText("Información de la reserva",{exact:true}).click();
    await modal.getByText("Norte 3", { exact: true }).waitFor();
    await modal.getByText("Mochila", { exact: true }).waitFor();
    assert.equal(await modal.getByRole("link", { name: "Abrir enlace de la reserva" }).getAttribute("href"), provider);
    await button("Ver aportación original").click();
    await modal.locator(".evidence pre").waitFor();
    assert.equal(await modal.locator(".evidence pre").textContent(), original);
    await button("Cerrar").click();

    await button("Añadir reserva").click();
    await button("Importar reservas").click();
    await button("Pegar texto o enlace").click();
    await modal.getByLabel("Enlace de la reserva").fill(provider);
    await button("Preparar borrador").click();
    await modal.getByRole("link", { name: "Consultar enlace original" }).waitFor();
    assert.equal(await modal.getByLabel("Fecha", { exact: true }).inputValue(), "");
    assert.equal(await modal.getByRole("combobox", { name: "Tipo de reserva" }).inputValue(), "");
    assert.match(await modal.getByRole("status").innerText(), /Tipo de reserva, Fecha y Viajeros/);
    await modal.getByRole("combobox", { name: "Tipo de reserva" }).selectOption("stay");
    assert.match(await modal.getByRole("status").innerText(), /Lugar de estancia/);
    await button("Descartar borrador").click();
    await modal.waitFor({ state: "hidden" });
    assert.deepEqual(visits, []);
    console.log("Chromium móvil · texto y enlace, borrador recuperado, viajeros, original y descarte verificados.");
  } finally {
    await browser.close();
  }
}

check(process.argv[2]).catch((error) => { console.error(error); process.exitCode = 1; });
