const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function check(base) {
  const browser = await chromium.launch();
  try {
    const mobile = { viewport: { width: 390, height: 844 }, isMobile: true };
    const owner = await browser.newPage(mobile);
    const button = (page, name) => page.getByRole("button", { name, exact: true });
    await owner.goto(base);
    await button(owner, "Abrir viaje de ejemplo").click();
    await button(owner, "Viaje").click();
    await button(owner, "Ideas").click();
    await button(owner, "Nueva idea").click();
    await owner.getByLabel("Lugar o plan").fill("Mercado de Cebú");
    await owner.getByLabel("Compartir con todo el grupo").check();
    await button(owner, "Guardar idea").click();
    const ballot = page => page.getByRole("combobox", { name: "Mi voto sobre Mercado de Cebú" });
    await ballot(owner).selectOption("yes");
    await owner.getByText(/Me apunto · 1\s+Paso · 0/).waitFor();
    const path = "/api/trips/" + new URL(owner.url()).searchParams.get("viaje");

    async function invite(who) {
      const page = await browser.newPage(mobile);
      const token = await (await owner.request.post(base + path + "/invite", { data: { member: who } })).json();
      assert.ok((await page.request.post(base + "/api/session", { data: {} })).ok());
      assert.ok((await page.request.post(base + "/api/join", { data: token })).ok());
      await page.goto(owner.url());
      await button(page, "Viaje").click();
      await button(page, "Ideas").click();
      await button(page, "Todas las ideas visibles").click();
      return page;
    }

    const guest = await invite("noa");
    await guest.getByText(/Me apunto · 1\s+Paso · 0/).waitFor();
    assert.equal(await ballot(guest).count(), 0);
    const traveler = await invite("rai");
    await ballot(traveler).selectOption("no");
    await traveler.getByText(/Me apunto · 1\s+Paso · 1/).waitFor();
    await ballot(traveler).selectOption("");
    await traveler.getByText(/Me apunto · 1\s+Paso · 0/).waitFor();
    await button(owner, "Editar idea").click();
    await owner.getByText(/el grupo volverá a votar/).waitFor();
    await owner.getByLabel("Día de la idea").fill("2027-02-08");
    await button(owner, "Guardar idea").click();
    await owner.getByText(/Me apunto · 0\s+Paso · 0/).waitFor();
    assert.equal(await ballot(owner).inputValue(), "");
    console.log("Chromium móvil · votación entre viajeros, retirada, lector y cambio de fecha verificados.");
  } finally {
    await browser.close();
  }
}

check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
