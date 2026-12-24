const { checkTripAccess } = require("./trip_access.cjs");
const playwright = require("playwright");
const assert = require("node:assert/strict");

async function run(base) {
  const engine = playwright[process.env.TRIPPANEL_BROWSER || "chromium"];
  const browser = await engine.launch();
  const errors = [];
  try {
    const actor = async (width) => {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(7500);
      await page.goto(base + "/?lang=es");
      await page.getByRole("button", { name: "Abrir viaje de ejemplo" }).waitFor();
      return page;
    };
    const api = (page, path, data) =>
      page.evaluate(
        async ({ path, data }) => {
          const r = await fetch(
            path,
            data == null
              ? {}
              : {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify(data),
                }
          );
          return { status: r.status, body: await r.json() };
        },
        { path, data }
      );
    const owner = await actor(1366),
      reader = await actor(320);
    const trip = (
      await api(owner, "/api/trips", {
        name: "Alex",
        title: "Filipinas",
        date: "2027-02-06",
        timezone: "Asia/Manila",
      })
    ).body.id;
    const token = (await api(owner, "/api/trips/" + trip + "/invite", { name: "Noa", role: "viewer" })).body
      .token;
    assert.equal((await api(reader, "/api/join", { token })).status, 200);
    assert.equal((await api(reader, "/api/join", { token })).status, 404);
    await checkTripAccess({ owner, reader, trip, api });

    // Two owner tabs. A previous invitation must not be able to cancel its replacement.
    const path = "/api/trips/" + trip;
    const first = (await api(owner, path + "/invite", { name: "Luz", role: "contributor" })).body.token;
    await owner.goto(base + "/?viaje=" + trip + "&lang=es");
    await owner.getByRole("button", { name: "Compartir", exact: true }).click();
    await owner.getByRole("button", { name: "Gestionar accesos", exact: true }).click();
    await owner.getByRole("button", { name: "Anular invitación · Luz", exact: true }).click();
    const luz = (await api(owner, path)).body.members.find((m) => m.name === "Luz");
    const replacement = (await api(owner, path + "/invite", { member: luz.id, version: luz.accessVersion }))
      .body.token;
    const confirm = owner.getByRole("button", { name: "Anular invitación", exact: true });
    await confirm.click();
    await owner.locator(".access-conflict").waitFor();
    assert.equal(await owner.locator(".access-success").count(), 0);
    assert.equal((await api(reader, "/api/join", { token: first })).status, 404);
    assert.equal((await api(reader, "/api/join", { token: replacement })).status, 409);
    await owner.getByRole("button", { name: "Anular invitación · Luz", exact: true }).click();
    await confirm.click();
    await owner.locator(".access-success").waitFor();
    assert.equal((await api(reader, "/api/join", { token: replacement })).status, 404);
    console.log(
      "Dos pestañas · se protege la invitación nueva y se cancela solo al confirmar la versión vigente."
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
run(process.argv[2]).catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
