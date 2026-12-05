"use strict";

// Idioma de la interfaz. El español es el idioma de origen: cada texto en español es
// la clave de su traducción y, si no hay traducción, se muestra tal cual. El servidor
// decide el idioma (?lang= en la portada, que deja la cookie tp_lang), lo escribe en
// <html lang> y, en inglés, sirve el diccionario TripPanelEnglish antes que este archivo.
function createTripI18n(language, dictionary) {
  const lang = language === "en" ? "en" : "es";
  const words = lang === "en" && dictionary ? dictionary : {};
  const fill = (text, values) =>
    values
      ? text.replace(/\{(\w+)\}/g, (mark, key) => (Object.hasOwn(values, key) ? String(values[key]) : mark))
      : text;
  // tr("Texto en español", { variable }) devuelve el texto en el idioma activo.
  const tr = (text, values) => fill(Object.hasOwn(words, text) ? words[text] : text, values);
  // trn(n, "1 reserva", "{n} reservas") elige singular o plural y rellena {n}.
  const trn = (count, one, many, values) => tr(count === 1 ? one : many, { n: count, ...values });
  // Etiqueta para Intl: en español, la que ya usaba cada llamada; en inglés, siempre en-GB.
  const locale = (spanish = "es") => (lang === "en" ? "en-GB" : spanish);
  return { lang, tr, trn, locale };
}

const TripI18n = createTripI18n(
  typeof document === "undefined" ? "es" : document.documentElement.lang,
  typeof TripPanelEnglish === "object" ? TripPanelEnglish : null,
);
const tr = TripI18n.tr;
const trn = TripI18n.trn;

if (typeof module !== "undefined") module.exports = { ...TripI18n, create: createTripI18n };
