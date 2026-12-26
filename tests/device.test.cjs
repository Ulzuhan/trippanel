const { test } = require("node:test");
const assert = require("node:assert/strict");
const { snapshot, checkedTickets, ticketsFor, openPack } = require("../src/device/pack.ts");
const { newProfile, sealPack, unlock, unpack } = require("../src/device/vault.ts");
const { fromBooking, buildPatch } = require("../src/schedule.tsx");

function example() {
  return {
    title: "Ejemplo",
    id: "sample",
    me: "alex",
    timezone: "Asia/Tokyo",
    members: [{ id: "noa", name: "SECRET_NAME" }],
    share: "SECRET_PUBLIC_LINK",
    pendingMail: [{ body: "SECRET_BODY" }],
    bookings: [
      {
        id: "a",
        kind: "flight",
        revision: 2,
        canPropose: true,
        date: "2027-02-06",
        from: "Osaka",
        to: "Tokyo",
        depart: "12:45",
        arrive: "13:50",
        travelers: ["alex", "SECRET_FRIEND"],
        provider: "TripAir",
        private: {
          locator: "SECRET_REF",
          note: "SECRET_NOTE",
          address: "SECRET_ADDRESS",
          url: "SECRET_URL",
          documents: [
            { id: "doc.1", version: 1, name: "Ticket.pdf", travelers: ["SECRET_FRIEND"] },
            { id: "doc.2", version: 2, name: "Boarding.png" },
          ],
        },
      },
      { id: "SECRET_OTHER", kind: "flight", travelers: ["noa"], private: { attachment: "SECRET_FILE" } },
      { id: "SECRET_CANCELLED", kind: "car", cancelled: true, travelers: ["alex"] },
    ],
    places: {
      a: {
        from: { lat: 0, lon: 180, version: 1, memo: "SECRET_POINT" },
        to: { lat: null, lon: null, version: 2 },
      },
      SECRET_OTHER: { to: { lat: 1, lon: 22 } },
    },
  };
}
test("Device projection contains only my confirmed schedule, selected tickets and corresponding pins", () => {
  const t = example(),
    options = ticketsFor(t);
  assert.equal(options.length, 2);
  const pack = snapshot(t, [options[0]], []);
  assert.doesNotMatch(JSON.stringify(pack), /SECRET_|Boarding\.png|doc\.2/);
  assert.equal(pack.bookings.length, 1);
  assert.deepEqual(pack.bookings[0].travelers, []);
  assert.equal(pack.places.a.from.lat, 0);
  assert.equal(pack.places.a.to.lat, null);
  assert.equal(pack.places.a.to.version, 2);
});
test("On reconnect a previous ticket is marked, revoked or replaced files are dropped individually", () => {
  const t = example(),
    list = ticketsFor(t);
  const docs = t.bookings[0].private.documents;
  docs[0].version++;
  docs[1].previous = true;
  const check = checkedTickets(t, list);
  assert.deepEqual(check.keep, [1]);
  assert.equal(check.tickets[0].previous, true);
  assert.equal(check.tickets[0].id, "doc.2");
  docs.splice(1);
  assert.deepEqual(checkedTickets(t, list).keep, []);
  assert.deepEqual(checkedTickets({ ...t, me: "noa" }, list).tickets, []);
});
test("A device copy requires the right passphrase, user, revision and integrity", async () => {
  const scope = "a".repeat(64);
  const secret = "phrase for tests only";
  const { profile, key } = await newProfile(scope, secret);
  assert.equal(key.extractable, false);
  assert.ok(!JSON.stringify(profile).includes(secret));
  await assert.rejects(unlock(profile, "wrong phrase"));
  await assert.rejects(unlock({ ...profile, blocked: true }, secret));
  await assert.rejects(unlock({ ...profile, scope: "b".repeat(64) }, secret));
  const pack = snapshot(example(), [], []);
  const info = {
    scope,
    owner: "b".repeat(64),
    saved: 123,
    version: "c".repeat(64),
    files: 0,
    epoch: 7,
    drafts: 0,
  };
  const record = await sealPack(key, info, pack);
  assert.ok(!Buffer.from(record.data.bytes).includes("TripAir"));
  const reopened = await openPack(profile, await unlock(profile, secret), record);
  assert.deepEqual(reopened.pack, JSON.parse(JSON.stringify(pack)));
  for (const altered of [
    { saved: 3 },
    { epoch: 42 },
    { version: "new" },
    { owner: "other" },
    { files: 1 },
    { serial: "other" },
  ]) {
    await assert.rejects(unpack(key, { ...record, ...altered }));
  }
});
test("In-app drafts use the existing versioned schedule format and retain the original base", () => {
  const b = example().bookings[0],
    base = fromBooking(b);
  const ref = { trip: "sample", member: "alex", booking: "a", version: b.revision };
  const values = {
    date: b.date,
    time: "12:55",
    arriveDate: "",
    arrive: b.arrive,
    bagDropDate: "",
    bagDropCloses: "",
    reason: "  screen  ",
  };
  const patch = buildPatch(ref, b.kind, base, values);
  assert.deepEqual(patch, {
    ...ref,
    format: "trippanel-schedule-v1",
    reason: "screen",
    base: { start: [b.date, b.depart] },
    edits: { start: [b.date, "12:55"] },
  });
  for (const item of [{ reason: " " }, { time: b.depart }, { time: "14:00" }, { bagDropCloses: "14:45" }])
    assert.throws(() => buildPatch(ref, b.kind, base, { ...values, ...item }));
});
