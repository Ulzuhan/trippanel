const { test } = require("node:test");
const assert = require("node:assert/strict");
const TripI18n = require("../src/i18n.ts");
const english = require("../src/en.json");

test("Sin documento, la interfaz queda en español y devuelve el texto de origen", () => {
  assert.equal(TripI18n.lang, "es");
  assert.equal(TripI18n.tr("No se pudo completar la operación."), "No se pudo completar la operación.");
  assert.equal(TripI18n.locale(), "es");
  assert.equal(TripI18n.locale("es-ES"), "es-ES");
});

test("En español rellena variables y elige singular o plural sin traducir", () => {
  const es = TripI18n.create("es", english);
  assert.equal(es.tr("Tramo {n} de {total}", { n: 2, total: 3 }), "Tramo 2 de 3");
  assert.equal(es.trn(1, "1 reserva", "{n} reservas"), "1 reserva");
  assert.equal(es.trn(4, "1 reserva", "{n} reservas"), "4 reservas");
  assert.equal(es.trn(1234, "1 reserva", "{n} reservas", { n: "1.234" }), "1.234 reservas");
  assert.equal(es.tr("No se pudo completar la operación."), "No se pudo completar la operación.");
});

test("En inglés traduce, conserva el español si falta la traducción y usa en-GB", () => {
  const words = { ...english, "Tramo {n} de {total}": "Leg {n} of {total}", "{n} reservas": "{n} bookings", "1 reserva": "1 booking" };
  const en = TripI18n.create("en", words);
  assert.equal(en.lang, "en");
  assert.equal(en.tr("No se pudo completar la operación."), "The operation could not be completed.");
  assert.equal(en.tr("Tramo {n} de {total}", { n: 2, total: 3 }), "Leg 2 of 3");
  assert.equal(en.trn(1, "1 reserva", "{n} reservas"), "1 booking");
  assert.equal(en.trn(5, "1 reserva", "{n} reservas"), "5 bookings");
  assert.equal(en.tr("Texto sin traducir"), "Texto sin traducir");
  assert.equal(en.locale(), "en-GB");
  assert.equal(en.locale("es-ES"), "en-GB");
});

test("Un idioma desconocido o sin diccionario cae en español", () => {
  assert.equal(TripI18n.create("it", english).lang, "es");
  assert.equal(TripI18n.create("en", null).tr("No se pudo completar la operación."), "No se pudo completar la operación.");
});

test("Las marcas sin valor y las claves heredadas no se tocan", () => {
  const en = TripI18n.create("en", english);
  assert.equal(en.tr("Faltan {n} días", {}), "Faltan {n} días");
  assert.equal(en.tr("constructor"), "constructor");
  assert.equal(en.tr("toString"), "toString");
  assert.equal(en.tr("{x}", { x: "<b>" }), "<b>");
});

for (const [lang, label, locale] of [["fr", "Voyage", "fr-FR"], ["de", "Reise", "de-DE"]]) {
  test(lang + " comparte el catálogo, los parámetros y el formato regional", () => {
    const t = TripI18n.create(lang);
    assert.equal(t.locale(), locale);
    assert.equal(t.tr("Viaje"), label);
    for (const [source, file] of [["src", "en"], ["internal/domain", "translations"]]) {
      const base = require(`../${source}/${file}.json`);
      const words = require(`../${source}/${lang}.json`);
      const fields = text => (text.match(/\{\w+\}/g) ?? []).sort();
      assert.deepEqual(Object.keys(words).sort(), Object.keys(base).sort());
      for (const [key, word] of Object.entries(words)) {
        assert.ok(word.trim() && !word.includes("▁"), key);
        assert.deepEqual(fields(word), fields(base[key]), key);
      }
    }
  });
}
