const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { join } = require("node:path");

// Alex and Noa are independent profiles. Exercise the same UI against both
// loopback sessions and the Account/GoTrue portal, after the 13:00 change.
async function checkTripAccess({ owner, reader, trip, api }) {
  const path = "/api/trips/" + trip;
  const ownerTrip = (await api(owner, path)).body;
  const readerTrip = (await api(reader, path)).body;
  const alex = ownerTrip.me,
    noa = readerTrip.me;
  const membership = ownerTrip.members.find((m) => m.id === noa);
  assert.equal(membership.role, "viewer");
  const privateFlight = ownerTrip.bookings.find((b) => b.private?.locator === "FICT-PORTAL");
  if (privateFlight) {
    assert.equal(privateFlight.depart, "13:00");
    const publicFlight = readerTrip.bookings.find((b) => b.id === privateFlight.id);
    assert.equal(publicFlight.depart, "13:00");
    assert.equal(publicFlight.private, undefined);
  }
  const post = async (p, endpoint, data) => {
    const result = await api(p, path + endpoint, data);
    assert.equal(result.status, 200, endpoint);
    return result.body;
  };
  const book = await post(owner, "/bookings", {
    kind: "ferry",
    date: "2027-02-07",
    from: "Coron",
    to: "El Nido",
    depart: "08:40",
    travelers: [alex, noa],
    locator: "FICT-BOAT",
    requestId: "boat-together-1",
  });
  const privateStay = await post(owner, "/bookings", {
    kind: "stay",
    date: "2027-02-07",
    location: "Hotel ficticio",
    travelers: [alex],
    locator: "FICT-ONLY",
    url: "https://example.invalid/only-alex",
    requestId: "stay-alex-2",
  });
  const ticket = await readFile(join(__dirname, "../fixtures/billete-ferry.pdf"));
  const upload = async (booking, name, travelers) =>
    (
      await post(owner, "/documents", {
        requestId: "upload-" + name,
        booking,
        name,
        travelers,
        file: ticket.toString("base64"),
      })
    ).id;
  const mine = await upload(book.id, "Alex.pdf", []);
  const shared = await upload(book.id, "Grupo.pdf", [noa]);
  const individual = await upload(book.id, "Noa.pdf", [noa]);
  const view = async (page) => (await api(page, path)).body;
  const body = await view(reader);
  assert(!JSON.stringify(body).match(/Alex\.pdf|only-alex|FICT-ONLY|FICT-PORTAL/));
  assert.equal(body.bookings.find((b) => b.id === privateStay.id).private, undefined);
  assert.match(JSON.stringify(await view(owner)), /only-alex/);
  const getFile = (page, id) =>
    page.evaluate(
      async (url) => {
        const r = await fetch(url);
        return r.ok ? await new Blob([await r.arrayBuffer()]).text().then((t) => t.slice(0, 5)) : r.status;
      },
      path + "/documents/" + id
    );
  assert.equal(await getFile(reader, mine), 404);
  assert.equal(await getFile(reader, individual), "%PDF-");
  assert.equal(
    (await api(reader, path + "/access", { member: alex, action: "withdraw", version: 0 })).status,
    403
  );
  assert.equal(
    (
      await api(reader, path + "/documents/access", {
        booking: book.id,
        replace: shared,
        version: 1,
        requestId: "reader-attempt",
        travelers: [],
      })
    ).status,
    403
  );
  const share = ownerTrip.share || (await post(owner, "/share", {})).share;
  for (const suffix of ["", "/calendar.ics"]) {
    const publication = await reader.evaluate(
      async (link) => {
        const r = await fetch(link, { credentials: "omit" });
        return { ok: r.ok, content: await r.text() };
      },
      "/s/" + share + suffix
    );
    assert(publication.ok && publication.content.includes("El Nido"));
    assert.doesNotMatch(publication.content, /FICT-|Alex\.pdf|Grupo\.pdf|Noa\.pdf|only-alex|\/documents\//);
  }

  for (const lang of ["es", "en", "fr", "de"]) {
    for (const theme of ["light", "dark"]) {
      const publicPage = await reader.evaluate(
        async (link) => {
          const r = await fetch(link, { credentials: "omit" });
          return await r.text();
        },
        "/s/" + share + "?lang=" + lang + "&theme=" + theme
      );
      assert(publicPage.includes('<html lang="' + lang + '">'));
      assert(publicPage.includes('<body data-schedule="' + theme + '">'));
      assert(publicPage.includes('href="?lang=' + lang + "&amp;theme="));
      assert.doesNotMatch(publicPage, /FICT-|Alex\.pdf|Grupo\.pdf|Noa\.pdf|only-alex|\/documents\/|<script/);
    }
  }
  const dialog = owner.getByRole("dialog");
  const button = (p, name) => p.getByRole("button", { name, exact: true });
  async function openTicket(page) {
    await page.goto(new URL("/?viaje=" + trip + "&vista=viaje&lang=es", page.url()).href);
    await button(page, "Reservas y billetes").click();
    const d = page.getByRole("dialog");
    await d.getByRole("searchbox").fill("FICT-BOAT");
    await d.locator('[data-action="directory-detail"]').click();
    await d.getByRole("link", { name: /Grupo\.pdf/ }).waitFor();
  }
  await openTicket(reader);
  await openTicket(owner);
  await dialog.getByText("Gestionar documentos", { exact: true }).click();
  await button(dialog, "Editar acceso · Noa.pdf").click();
  assert.equal(await dialog.locator("input[type=file]").count(), 0);
  await dialog.getByLabel("Noa", { exact: true }).uncheck();
  await button(dialog, "Guardar permisos").click();
  await dialog.getByText("Permisos guardados.", { exact: true }).waitFor();
  await reader.bringToFront();
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await reader.getByRole("dialog").waitFor({ state: "hidden" });
  assert.equal(await reader.locator('a[href$="/' + individual + '"]').count(), 0);
  assert.equal(await getFile(reader, individual), 404);
  assert.equal(await getFile(reader, shared), "%PDF-");
  assert.equal(await getFile(owner, individual), "%PDF-");
  await button(dialog, "Cerrar").click();
  await button(owner, "Compartir").click();
  await button(dialog, "Gestionar accesos").click();
  await button(dialog, "Retirar acceso · Noa").click();
  await button(dialog, "Retirar acceso").click();
  await dialog.getByText("Acceso retirado.", { exact: true }).waitFor();
  await reader.bringToFront();
  await reader.evaluate(() => window.dispatchEvent(new Event("focus")));
  await reader.waitForURL((url) => url.searchParams.get("vista") === "mis-viajes");
  assert.equal((await api(reader, path)).status, 404);
  assert.equal(await getFile(reader, shared), 404);
  assert.equal((await api(reader, "/api/session", {})).body.authenticated, true);
  assert.equal((await api(owner, path + "/invite", { member: noa })).status, 409);
  await button(dialog, "Devolver acceso · Noa").click();
  await button(dialog, "Devolver acceso").click();
  await dialog.getByText("Acceso restablecido.", { exact: true }).waitFor();
  assert.equal((await view(reader)).me, noa);
  assert.equal(await getFile(reader, individual), 404);
  assert.equal(await getFile(reader, shared), "%PDF-");
  await post(owner, "/share", { revoke: true });
  for (const suffix of ["", "/calendar.ics"]) {
    assert.equal(
      await reader.evaluate(
        async (p) => (await fetch(p, { credentials: "omit" })).status,
        "/s/" + share + suffix
      ),
      404
    );
  }
  console.log(
    "Accesos · reserva privada, PDF individual y de grupo, retirada y devolución a la misma cuenta, resumen y calendario."
  );
}
module.exports = { checkTripAccess };
