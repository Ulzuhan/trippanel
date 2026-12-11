const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function run(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 360, height: 800 }, isMobile: true });
    const button = name => page.getByRole("button", { name, exact: true });
    await page.goto(base);
    await button("Crear viaje").waitFor();
    async function post(path, data) {
      const response = await page.request.post(base + path, { data });
      assert.ok(response.ok(), await response.text());
      return response.json();
    }
    const trip = await post("/api/trips", {title:"Japón", timezone:"Asia/Tokyo", date:"2019-02-01", name:"Mar"});
    const root = "/api/trips/" + trip.id;
    const owner = (await (await page.request.get(base + root)).json()).me;
    const flight = {kind:"flight", date:"2019-02-01", depart:"06:30", flightNumber:"TP201",
      from:"Osaka", to:"Tokio", travelers:[owner], locator:"SOLO-DETALLE"};
    const booking = (await post(root + "/bookings", flight)).id;
    await post(root + "/bookings/" + booking + "/place", {slot:"from",version:0,lat:34.43,lon:135.24});
    await post(root + "/bookings/" + booking + "/place", {slot:"to",version:0,lat:35.55,lon:139.78});
    const another = await post("/api/trips", {title:"Portugal", timezone:"Europe/Lisbon", date:"2020-02-01", name:"Mar"});
    const root2 = "/api/trips/" + another.id;
    const owner2 = (await (await page.request.get(base + root2)).json()).me;
    await post(root2 + "/bookings", {...flight, date:"2020-02-01", from:"Lisboa", to:"Oporto", travelers:[owner2]});
    await page.goto(base + "/?viaje=" + another.id);
    await page.getByRole("link", { name: "TripPanel, mis viajes", exact: true }).click();
    await button("Mis vuelos").click();
    const dialog = page.getByRole("dialog");
    const row = dialog.getByRole("listitem").filter({hasText:"Osaka → Tokio"});
    await row.waitFor();
    assert.equal(await dialog.getByRole("listitem").count(), 2);
    await row.getByLabel("Estado en mi historial").selectOption("flown");
    await dialog.getByText("1 tramo volado · 1 viaje · 1 destino", { exact:true }).waitFor();
    await dialog.getByText(/km en línea recta · 1 de 1 tramos/).waitFor();
    await dialog.getByLabel("Año de salida").fill("2019");
    await dialog.getByLabel("Estado del vuelo").selectOption("flown");
    await button("Aplicar filtros").click();
    await dialog.getByRole("heading", {name:"Estadísticas de 2019"}).waitFor();
    assert.equal(await dialog.getByRole("listitem").count(), 1);
    assert.ok(!(await dialog.textContent()).includes("SOLO-DETALLE"));
    await row.getByRole("button", {name:"Ver reserva"}).click();
    await dialog.getByText("SOLO-DETALLE", {exact:true}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("viaje"), trip.id);
    await button("Volver a Mis vuelos").click();
    await row.waitFor();
    assert.equal(await dialog.getByLabel("Año de salida").inputValue(),"2019");
    await row.getByLabel("Estado en mi historial").selectOption("missed");
    await dialog.getByText("Ningún vuelo coincide con el estado elegido.").waitFor();
    await button("Cerrar").click();
    await page.getByRole("combobox", { name: "Mis viajes", exact: true }).selectOption("");
    await button("Mis vuelos").click();
    await row.waitFor();
    assert.equal(await row.getByLabel("Estado en mi historial").inputValue(), "missed");
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    console.log("Chromium móvil · historial personal entre viajes, distancia, filtros y detalle de la reserva.");
  } finally { await browser.close(); }
}
run(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
