const assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");

const [origin] = process.argv.slice(2);
const button = (page, name) => page.getByRole("button", { name, exact: true });

async function signedInOnTrip(page) {
  const trigger = page.locator("#trip-menu-trigger");
  await trigger.click();
  await button(page, "Cerrar sesión").waitFor();
  await trigger.press("Escape");
  assert.ok(await trigger.evaluate(el => el === document.activeElement && !el.parentElement.open));
}

async function run() {
  const engine = process.env.TRIPPANEL_ACCOUNT_BROWSER === "webkit" ? webkit : chromium;
  const browser = await engine.launch();
  try {
    const device = await browser.newContext();
    const owner = await device.newPage();
    await owner.goto(origin);
    // El selector de KaiCorp Labs lleva la sesión a las otras herramientas solo mientras está abierta.
    const jumps = () => owner.locator("#kc-app-switcher .kc-switcher-list a").evaluateAll(links => links.map(a => a.href));
    await button(owner, "Entrar con Account").waitFor();
    assert.ok((await jumps()).every(href => !href.includes("sso")));
    await button(owner, "Entrar con Account").click();
    await button(owner, "Cerrar sesión").waitFor();
    const signedIn = await jumps();
    assert.equal(signedIn.length, 10);
    assert.equal(signedIn[1], "https://tabup.kaicorplabs.com/?sso=1&lang=es");
    assert.deepEqual(signedIn.filter(href => new URL(href).searchParams.get("sso")!=="1"), [origin+"/", "https://status.kaicorplabs.com/app?lang=es", "https://oneleft.kaicorplabs.com/?lang=es", "https://games.kaicorplabs.com/?lang=es"]);
    await button(owner, "Abrir viaje de ejemplo").click();
    await owner.waitForURL(url => url.searchParams.has("viaje"));
    const trip = owner.url();

    const otherDevice = await browser.newContext();
    const second = await otherDevice.newPage();
    await second.clock.install();
    await second.goto(trip);
    await button(second, "Entrar con Account").click();
    await signedInOnTrip(second);

    const ticket = await device.newPage();
    await ticket.goto(trip);
    await button(ticket, "Viaje").click();
    await button(ticket, "Reservas y billetes").click();
    const dialog = ticket.getByRole("dialog");
    await dialog.getByRole("searchbox").fill("FICT-A7");
    await dialog.getByRole("button", { name: /^Ver reserva/ }).click();
    await dialog.getByText("FICT-A7", { exact: true }).waitFor();

    await owner.locator("#trip-menu-trigger").click();
    await button(owner, "Cerrar sesión").click();
    await button(owner, "Entrar con Account").waitFor();
    assert.ok((await jumps()).every(href => !href.includes("sso")));
    await button(ticket, "Entrar con Account").waitFor({ timeout: 5000 });
    assert.equal(await ticket.locator("#dialog-body").textContent(), "");
    assert.equal(new URL(ticket.url()).search, "");
    await second.reload();
    await signedInOnTrip(second);
    assert.equal(new URL(second.url()).searchParams.get("viaje"), new URL(trip).searchParams.get("viaje"));

    await second.bringToFront();
    await button(second, "Viaje").click();
    await button(second, "Reservas y billetes").click();
    const search = second.getByRole("dialog").getByRole("searchbox");
    await search.fill("FICT-A7");
    await second.route("**/api/session", route => route.abort());
    const failure = second.waitForEvent("requestfailed", request => request.url().endsWith("/api/session"));
    await second.clock.fastForward(60001);
    await failure;
    assert.equal(await search.inputValue(), "FICT-A7");
    await second.unroute("**/api/session");
    const checked = second.waitForResponse(response => response.url().endsWith("/api/session") && response.ok());
    await second.clock.fastForward(60001);
    await checked;
    assert.equal(await search.inputValue(), "FICT-A7");
    assert.ok(await search.evaluate(input => input === document.activeElement));

    // Invalidate the server session without sending the logout message between tabs.
    const response = await otherDevice.request.post(origin + "/api/auth/logout", { data: {} });
    assert.ok(response.ok());
    await second.clock.fastForward(60001);
    await button(second, "Entrar con Account").waitFor();
    assert.equal(await second.locator("#dialog-body").textContent(), "");
    assert.equal(new URL(second.url()).searchParams.get("vista"), "viaje");
    await button(second, "Entrar con Account").click();
    await second.locator('[aria-current="page"][data-id="Viaje"]').waitFor();
    assert.equal(new URL(second.url()).searchParams.get("viaje"), new URL(trip).searchParams.get("viaje"));
    await button(second, "Cambios").click();
    await second.reload();
    await second.locator('[aria-current="page"][data-id="Cambios"]').waitFor();
    assert.equal(new URL(second.url()).searchParams.get("vista"), "cambios");

    await button(second, "Viaje").click();
    await button(second, "Reservas y billetes").click();
    await search.fill("FICT-A7");
    assert.ok((await otherDevice.request.post(origin + "/api/auth/logout", { data: {} })).ok());
    const replacement = await otherDevice.newPage();
    await replacement.goto(origin);
    await button(replacement, "Entrar con Account").click();
    await signedInOnTrip(replacement);
    await second.bringToFront();
    await second.clock.fastForward(60001);
    await second.locator('[aria-current="page"][data-id="Hoy"]').waitFor();
    assert.equal(await second.locator("#dialog-body").textContent(), "");
    await signedInOnTrip(second);
    console.log("Cierre entre pestañas, independencia del segundo dispositivo y recuperación de Viaje y Cambios verificados.");
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
