const assert = require("node:assert/strict");

// Two devices signed into the same trip, plus a reader invited through Account.
async function checkCalendarMail({ owner, second, reader, trip, api }) {
  const path = "/api/trips/" + trip;
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const dialog = owner.getByRole("dialog");
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:account-flight@tripit.com",
    "DTSTART:20270206T074000Z", "DTEND:20270206T100000Z", "SUMMARY:TP204 NRT to CEB",
    "DESCRIPTION:[Flight] NRT to CEB\\nConfirmation code: FICT-PORTAL", "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
  await button(owner, "Añadir reserva").click();
  await button(owner, "Importar reservas").click();
  await dialog.getByLabel("Archivos de la reserva").setInputFiles({
    name: "vuelo.ics", mimeType: "text/calendar", buffer: Buffer.from(ics),
  });
  const preview = owner.waitForResponse(response => new URL(response.url()).pathname === path + "/migrations");
  await button(dialog, "Preparar importación").click();
  assert.equal((await preview).status(), 200);
  await button(dialog, "Revisar").click();
  assert.equal(await dialog.getByLabel("Hora de salida", { exact: true }).inputValue(), "15:40");
  await dialog.getByRole("checkbox", { name: "Alex" }).check();
  await button(dialog, "Confirmar y guardar reserva").click();
  await dialog.waitFor({ state: "hidden" });
  const { share } = (await api(owner, path + "/share", {})).body;
  async function publicFlight(expectedTime, expectedFlight) {
    const response = await reader.evaluate(async share => {
      const res = await fetch("/s/" + share + "/calendar.ics", { credentials: "omit" });
      return { status: res.status, text: await res.text() };
    }, share);
    assert.equal(response.status, 200);
    assert.equal(response.text.match(/BEGIN:VEVENT/g)?.length, 1);
    assert.ok(response.text.includes("DTSTART:" + expectedTime));
    assert.ok(response.text.includes("SUMMARY:" + expectedFlight + " "));
    assert.ok(!response.text.includes("FICT-PORTAL"));
    return response.text.match(/^UID:(.+)$/m)[1];
  }
  const uid = await publicFlight("20270206T074000Z", "TP204");
  const mail = [
    "From: vuelos@example.invalid", "Subject: Cambio de vuelo", "Content-Type: text/plain; charset=UTF-8", "",
    "Su vuelo ha sido reprogramado.", "Localizador: FICT-PORTAL", "Fecha: 2027-02-06",
    "Vuelo anterior: TP204", "Salida anterior: 15:40",
    "Nueva salida: 13:00", "Nuevo vuelo: TP202", "Cierre de equipaje: 12:15",
  ].join("\r\n");
  // The credential is accredited again at Account and collected once on return.
  await button(owner, "Viaje").click();
  await owner.getByText("Preferencias e integraciones", { exact: true }).click();
  await button(owner, "Conectar un asistente").click();
  await dialog.locator(".manual-setup summary").click();
  await dialog.getByLabel("Nombre del asistente").fill("Correo de prueba");
  await dialog.getByRole("checkbox", { name: /Añadir reservas/ }).check();
  const pickup = owner.waitForResponse(response =>
    /^\/api\/trips\/[\w-]+\/credentials\/[\w-]+\/token$/.test(new URL(response.url()).pathname));
  await button(dialog, "Crear credencial").click();
  // Account asks for consent only when it has none on record for TripPanel.
  const consent = owner.getByRole("button", { name: /Continue to TripPanel/ });
  await Promise.race([consent.waitFor().then(() => consent.click()), pickup]);
  assert.equal((await pickup).status(), 200);
  assert.equal(new URL(owner.url()).searchParams.get("viaje"), trip);
  await owner.getByRole("heading", { name: "Conectar por MCP" }).waitFor();
  const header = await dialog.getByLabel("Cabecera Authorization").inputValue();
  assert.match(header, /^Bearer tp_/);
  assert.equal(new URL(owner.url()).searchParams.has("asistente"), false);
  const issued = { body: { token: header.slice("Bearer ".length) } };
  await button(dialog, "Cerrar").click();
  const listed = (await api(owner, path + "/credentials")).body.credentials;
  assert.deepEqual(listed.map(c => [c.label, c.status]), [["Correo de prueba", "active"]]);
  async function importEmail() {
    const reply = await owner.evaluate(async ({ token, eml }) => {
      const res = await fetch("/mcp", {
        method: "POST", credentials: "omit",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer " + token },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
          name: "import_email", arguments: { requestId: "cambio-account", eml },
        } }),
      });
      return { status: res.status, body: await res.json() };
    }, { token: issued.body.token, eml: Buffer.from(mail).toString("base64") });
    assert.equal(reply.status, 200);
    assert.ok(reply.body.result && !reply.body.result.isError);
    return reply.body.result.structuredContent.id;
  }
  const receipt = await importEmail();
  const detail = await api(owner, path + "/mail/" + receipt);
  assert.equal(detail.body.state, "proposal");
  const privateMail = await api(reader, path + "/mail/" + receipt);
  assert.equal(privateMail.status, 403);
  assert.deepEqual(Object.keys(privateMail.body), ["error"]);
  assert.equal(await publicFlight("20270206T074000Z", "TP204"), uid);
  await second.goto(new URL("/?viaje=" + trip + "&vista=cambios", second.url()).href);
  await button(second, "Aprobar cambio").click();
  const confirmation = second.getByRole("dialog");
  await confirmation.waitFor();
  assert.equal(await publicFlight("20270206T074000Z", "TP204"), uid);
  await confirmation.locator('[data-action="approve"]').click();
  await second.getByText("Cambio confirmado.", { exact: true }).waitFor();
  assert.equal(await importEmail(), receipt);
  assert.equal((await api(owner, path + "/mail")).body.receipts.length, 1);
  assert.equal(await publicFlight("20270206T050000Z", "TP202"), uid);
  // A credential for every trip starts on the start screen and is collected there on return.
  await owner.getByRole("combobox", { name: "Mis viajes", exact: true }).selectOption("");
  await owner.getByRole("heading", { name: "Mis viajes", exact: true }).waitFor();
  await owner.locator(".trip-menu summary").click();
  await button(owner, "Asistentes").click();
  await dialog.locator(".manual-setup summary").click();
  await dialog.getByLabel("Nombre del asistente").fill("Todos mis viajes");
  const accountPickup = owner.waitForResponse(response =>
    /^\/api\/credentials\/[\w-]+\/token$/.test(new URL(response.url()).pathname));
  await button(dialog, "Crear credencial").click();
  await Promise.race([consent.waitFor().then(() => consent.click()), accountPickup]);
  assert.equal((await accountPickup).status(), 200);
  await owner.getByRole("heading", { name: "Conectar por MCP" }).waitFor();
  assert.equal(new URL(owner.url()).search, "");
  const everywhere = (await dialog.getByLabel("Cabecera Authorization").inputValue()).slice("Bearer ".length);
  await button(dialog, "Cerrar").click();
  const visible = await owner.evaluate(async token => {
    const res = await fetch("/mcp", {
      method: "POST", credentials: "omit",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer " + token },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_trips", arguments: {} } }),
    });
    return (await res.json()).result.structuredContent.trips.map(t => t.id);
  }, everywhere);
  assert.deepEqual(visible, [trip]);
  const all = (await api(owner, "/api/credentials")).body.credentials;
  assert.deepEqual(all.map(c => [c.label, c.trip]), [["Todos mis viajes", null], ["Correo de prueba", trip]]);
  await owner.getByRole("combobox", { name: "Mis viajes", exact: true }).selectOption(trip);
  await owner.waitForURL(url => url.searchParams.get("viaje") === trip);
  console.log("Vuelo de TripIt y correo por MCP · segundo dispositivo aprueba, el calendario mantiene el mismo evento, el lector solo recibe el horario confirmado y una credencial de todos los viajes se recoge en el inicio.");
}

module.exports = { checkCalendarMail };
