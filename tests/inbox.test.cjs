const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mailHeadcounts, searchText, matchesSearch, matchesFilter } = require("../src/mailFilters.ts");

test("A repeat can still need review. Old revisions and private alerts are not pending approvals", () => {
  for (const [row, want] of [
    [{ state: "proposal", repeats: 1 }, ["pending", "repeats"]],
    [{ state: "conflict", historical: true }, ["done"]],
    [{ state: "duplicate" }, ["repeats", "done"]],
    [{ state: "applied", repeats: 9 }, ["repeats", "done"]],
    [{ state: "automatic" }, ["done"]],
    [{ state: "price-alert" }, ["alerts"]],
    [{ state: "seat-alert", repeats: 1 }, ["repeats", "alerts"]],
    [{ state: "ambiguous" }, ["pending"]],
    [{ state: "discarded" }, ["done"]],
  ]) {
    assert.ok(matchesFilter(row, "all"));
    assert.deepEqual(
      ["pending", "repeats", "alerts", "done"].filter((k) => matchesFilter(row, k)),
      want,
    );
  }
});

test("Search ignores accents and flight number spacing", () => {
  const h = searchText("Cebú → Coron · TPF204 · Weiß");
  for (const q of ["CEBU", "cebU coron", "TPF 204", "tpf-204", "WEISS"])
    assert(matchesSearch(h, searchText(q)), q);
  assert(!matchesSearch(h, searchText("TPF202")));
});

test("Compare explicit numbers of travellers without assuming that places, dates or prices are people", () => {
  for (const q of [
    "Viajeros: 3",
    "3 huéspedes",
    "Party size: 3",
    "3 travellers",
    "Number of guests: 3",
    "Voyageurs : 3",
    "3 personnes",
    "Anzahl der Gäste: 3",
    "3 Reisende",
  ]) {
    assert.deepEqual(mailHeadcounts({ subject: "", body: q }), ["3"], q);
  }
  assert.deepEqual(
    mailHeadcounts({ subject: "Guests: 2", body: "2 guests\nPassengers: 3\n3 guests\nTravelers: 12" }),
    ["2", "3", "12"],
  );
  assert.deepEqual(
    mailHeadcounts({
      subject: "Tarifa para 2 personas desde 50 €",
      body: "TPF204\n06/02/27\nNº 3\n€ 3\nHabitaciones: 2\nGuest: Alex\n2-3 guests",
    }),
    [],
  );
});
