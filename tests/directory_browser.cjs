const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { chromium } = require("playwright");

async function run(base) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 360, height: 780 },
      isMobile: true,
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.goto(base);
    await button("Abrir viaje de ejemplo").click();
    await button("Viaje").click();
    const tripId = new URL(page.url()).searchParams.get("viaje");
    const api = base + "/api/trips/" + tripId;
    await button("Compartir").click();
    const sharing = page.getByRole("dialog", { name: "Compartir viaje" });
    await sharing.getByRole("button", { name: "Invitar a una persona" }).click();
    await page.getByRole("dialog", { name: "Invitar al viaje" })
      .getByText("Puede añadir reservas y aprobar cambios", { exact: true }).waitFor({ state: "attached" });
    await button("Volver a compartir").click();
    const [preview] = await Promise.all([
      page.waitForEvent("popup"),
      sharing.getByRole("link", { name: "Ver qué se compartirá" }).click(),
    ]);
    await preview.getByRole("heading", { level: 1 }).waitFor();
    const visible = await preview.locator("main ul").innerText();
    assert.match(visible, /TPF204/);
    assert.doesNotMatch(visible, /FICT-A7|FICT-B9|NOTA-LILA/);
    await preview.close();
    assert.equal((await (await page.request.get(api)).json()).share, null);
    await button("Crear enlace de lectura").click();
    const shared = await sharing.getByLabel("Enlace de lectura").inputValue();
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await button("Copiar enlace de lectura").click();
    await sharing.getByRole("status").getByText("Enlace copiado.").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), shared);
    await button("Copiar enlace del calendario").click();
    await sharing.getByRole("status").getByText("Enlace del calendario copiado.").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), shared + "/calendar.ics");
    const guest = await browser.newPage();
    await guest.goto(shared);
    assert.equal(await guest.locator("main ul").innerText(), visible);
    await button("Revocar ambos enlaces").click();
    await sharing.getByRole("link", { name: "Ver qué se compartirá" }).waitFor();
    assert.equal((await guest.reload()).status(), 404);
    await guest.close();
    await button("Cerrar").click();
    await button("Reservas y billetes").click();
    const directory = page.getByRole("dialog", { name: "Reservas y billetes" });
    const query = directory.getByRole("searchbox");
    const tickets = directory.getByRole("checkbox", {
      name: "Solo con billete disponible",
    });
    const rows = directory.getByRole("listitem");
    async function count(expected) {
      const text = expected === 1 ? "1 reserva" : expected + " reservas";
      await directory.getByRole("status").filter({
        hasText: new RegExp("^" + text + "$"),
      }).waitFor();
      assert.equal(await rows.count(), expected);
    }
    await count(5);
    const calls = [];
    page.on("request", (r) => calls.push(r.url()));
    await query.fill("  CEBU  tpf204 ");
    await count(2);
    await directory.getByLabel("Viajero", { exact: true }).selectOption("luz");
    await count(1);
    assert.ok((await rows.innerText()).includes("Luz"));
    await tickets.check();
    await count(0);
    await directory.getByLabel("Viajero", { exact: true }).selectOption("");
    await count(1);
    await query.fill("");
    await count(2);
    await directory.getByLabel("Tipo de reserva").selectOption("ferry");
    await count(1);
    await query.fill("naviera");
    await count(1);
    await rows.getByRole("button", { name: "Ver reserva" }).click();
    const detail = page.getByRole("dialog", { name: "Tagbilaran → Cebú" });
    await detail.getByText("Información de la reserva",{exact:true}).click();
    await detail.getByText("Aportado por", { exact: true }).waitFor();
    await detail.getByRole("button", { name: "Volver a los resultados" })
      .click();
    assert.equal(await query.inputValue(), "naviera");
    assert.equal(await tickets.isChecked(), true);
    assert.equal(
      await directory.getByLabel("Tipo de reserva").inputValue(),
      "ferry",
    );
    assert.equal(
      await rows.getByRole("button").evaluate((b) =>
        document.activeElement === b
      ),
      true,
    );
    await directory.getByLabel("Tipo de reserva").selectOption("");
    await query.fill("FICT-B9");
    await count(0);
    await tickets.uncheck();
    await count(0);
    await query.fill("FICT-A7");
    await count(1);
    assert.deepEqual(calls, []);
    assert.ok(!page.url().includes("FICT"));
    await button("Limpiar filtros").click();
    await count(5);
    await button("Cerrar").click();

    for (const message of ["m01", "m02", "m03"]) {
      assert.equal(
        (await page.request.post(api + "/replay/" + message, { data: {} }))
          .status(),
        200,
      );
    }
    assert.equal(
      (await page.request.post(api + "/changes/m03/approve", { data: {} }))
        .status(),
      200,
    );
    await Promise.all([page.waitForResponse(r => /\/api\/trips\/[^/]+\?drafts=first$/.test(r.url())), page.evaluate(() => dispatchEvent(new Event("online")))]);
    await button("Reservas y billetes").click();
    await query.fill("TPF202");
    await count(1);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      rows.getByRole("link", { name: "Descargar billete anterior al cambio" })
        .click(),
    ]);
    const pdf = await readFile(await download.path());
    assert.ok(pdf.toString("ascii", 0, 5) === "%PDF-");
    assert.ok(
      pdf.equals(
        await (await page.request.get(api + "/documents/flight-a")).body(),
      ),
    );
    await rows.getByRole("button").click();
    const history = page.getByRole("dialog").locator("details").filter({
      has: page.getByText("Historial de esta reserva",{exact:true}),
    });
    await history.locator("summary").first().click();
    assert.equal(await history.locator("article").count(), 3);
    await history.getByText(/Aprobado por Alex/).waitFor();
    await history.getByText(/15:40 → 13:00/).waitFor();
    await button("Volver a los resultados").click();
    await query.fill("TPF204");
    await count(1);
    await rows.getByRole("button").click();
    assert.equal(
      await page.getByText("Historial de esta reserva",{exact:true})
        .count(),
      0,
    );
    await button("Cerrar").click();

    const invite = await page.request.post(api + "/invite", {
      data: { member: "noa" },
    });
    const reader = await browser.newContext();
    await reader.request.post(base + "/api/session", { data: {} });
    assert.equal(
      (await reader.request.post(base + "/api/join", {
        data: { token: (await invite.json()).token },
      })).status(),
      200,
    );
    const readerPage = await reader.newPage();
    readerPage.on("pageerror", (e) => errors.push(e.message));
    await readerPage.goto(base + "/?viaje=" + tripId);
    try {
      await readerPage.getByRole("button", { name: "Viaje", exact: true }).click();
    } catch (error) {
      throw new Error((await readerPage.locator("main").innerText()) + "\n" + errors.join("\n"), { cause: error });
    }
    await readerPage.getByRole("button", { name: "Reservas y billetes" })
      .click();
    const view = readerPage.getByRole("dialog");
    await view.getByRole("searchbox").fill("cebu tpf202");
    await view.getByRole("button", { name: "Ver reserva" }).waitFor();
    assert.equal(await view.getByRole("link").count(), 0);
    await view.getByRole("button", { name: "Ver reserva" }).click();
    assert.equal(await view.getByText("FICT-A7").count(), 0);
    assert.equal(
      await view.getByText("Historial de esta reserva",{exact:true})
        .count(),
      0,
    );
    await view.getByRole("button", { name: "Volver a los resultados" }).click();
    for (const term of ["FICT-A7", "billete-ferry.pdf"]) {
      await view.getByRole("searchbox").fill(term);
      assert.equal(await view.getByRole("listitem").count(), 0);
    }
    await view.getByRole("searchbox").fill("");
    await view.getByRole("checkbox").check();
    assert.equal(await view.getByRole("listitem").count(), 0);
    assert.equal(
      (await reader.request.get(api + "/documents/flight-a")).status(),
      404,
    );
    assert.deepEqual(errors, []);
    console.log(
      "Chromium · reservas por tipo y viajero, búsquedas privadas, historial y billetes verificados.",
    );
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
