const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  forgetDrafts,
  parseCents,
  recall,
  remember,
  slot,
} = require("../src/share-cost-draft.ts");

const draft = {
  group: "01234567",
  payer: "76543210",
  people: ["76543210", "11223344"],
  kind: "flight",
  amount: "32,40",
  currency: "EUR",
  version: 3,
};
const trip = { id: "one", me: "alex" },
  cost = { id: "first" };
function storage(t) {
  const items = new Map();
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      get length() {
        return items.size;
      },
      key(index) {
        return [...items.keys()][index];
      },
      setItem(k, v) {
        items.set(k, v);
      },
      removeItem(k) {
        items.delete(k);
      },
      getItem(k) {
        return items.get(k) ?? null;
      },
    },
  });
  t.after(() => {
    delete globalThis.sessionStorage;
  });
  return items;
}

test("TabUp valida importes antes de redondear la vista previa", () => {
  for (const [s, c, n] of [
    ["10.01", "EUR", 1001],
    ["10,01", "EUR", 1001],
    ["0.01", "PHP", 1],
    ["0", "EUR", null],
    ["-1", "EUR", null],
    ["1e5", "EUR", null],
    ["1,001.25", "EUR", null],
    ["2.345", "EUR", null],
    ["2.00", "JPY", 200],
    ["0,01", "JPY", null],
    ["1", "...", null],
    ["1000000000", "USD", 1e11],
    ["1000000000.01", "USD", null],
  ])
    assert.equal(parseCents(s, c), n, s + " " + c);
});

test("El borrador sólo se recupera con la misma sesión, viaje, persona, coste y versión", (t) => {
  const items = storage(t);
  const key = slot("session", trip, cost);
  assert.ok(remember(key, draft));
  assert.deepEqual(recall(key, 3).draft, draft);
  for (const other of [
    slot("session-2", trip, cost),
    slot("session", { ...trip, me: "noa" }, cost),
    slot("session", { ...trip, id: "two" }, cost),
    slot("session", trip, { id: "other" }),
  ])
    assert.equal(recall(other, 3), null);
  assert.equal(recall(key, 4), null);
  assert.equal(items.size, 0);
  remember(key, draft, true);
  assert.equal(recall(key, 4).pending, true);
  items.set("unrelated", "ok");
  forgetDrafts("session");
  assert.equal(items.size, 2);
  forgetDrafts("session-2");
  assert.deepEqual([...items.entries()], [["unrelated", "ok"]]);
});

test("Un borrador caducado o dañado no altera una operación", (t) => {
  const items = storage(t);
  const key = slot("session", trip, cost);
  for (const raw of [
    "{",
    "null",
    ...[
      { draft, at: Date.now() - 86400001 },
      { draft: { ...draft, people: [draft.payer, draft.payer] } },
      { draft: { ...draft, currency: "e" } },
      { draft: { ...draft, kind: "unknown" } },
      { draft: { ...draft, group: "not-an-id" } },
      { draft, pending: "true" },
    ].map((v) => JSON.stringify({ pending: false, at: Date.now(), ...v })),
  ]) {
    items.set(key, raw);
    assert.equal(recall(key, 3), null);
    assert.equal(items.size, 0);
  }
  remember(key, { ...draft, op: "confirm", stamp: "not-saved-in-draft" });
  assert.deepEqual(recall(key, 3).draft, draft);
  forgetDrafts();
  assert.equal(items.size, 0);
});

test("La vista no depende de que el navegador permita almacenamiento", (t) => {
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    get() {
      throw Error("blocked");
    },
  });
  t.after(() => {
    delete globalThis.sessionStorage;
  });
  assert.equal(remember("item", draft), false);
  assert.equal(recall("item", 3), null);
  forgetDrafts();
});
