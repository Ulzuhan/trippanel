const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require("playwright");

async function check(origin) {
  const browser = await chromium.launch();
  try {
    const setup = await browser.newPage();
    await setup.goto(origin);
    await setup.getByRole("button", { name: "Entrar con Account" }).click();
    await setup.getByRole("button", { name: "Cerrar sesión" }).waitFor();
    await setup.getByRole("button", { name: "Abrir viaje de ejemplo" }).click();
    await setup.waitForURL(url => url.searchParams.has("viaje"));
    const destination = new URL(setup.url());
    destination.searchParams.set("vista", "cambios");

    const returning = await browser.newPage();
    // The first page still runs the candidate. The callback and its assets come from the released server.
    await returning.route("**/app.js", route => route.fulfill({
      path: path.resolve(__dirname, "../web/app.js"), contentType: "text/javascript",
    }), { times: 1 });
    await returning.goto(destination.href);
    await returning.getByRole("button", { name: "Entrar con Account" }).click();
    const active = returning.getByRole("navigation", { name: "Vistas del viaje" }).locator('[aria-current="page"]');
    await active.waitFor();
    assert.equal(new URL(returning.url()).searchParams.get("viaje"), destination.searchParams.get("viaje"));
    assert.equal(await active.textContent(), "Cambios");
    console.log("El servidor de retorno abre Cambios en el viaje del aviso desde una pestaña de la candidata.");
  } finally {
    await browser.close();
  }
}

check(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
