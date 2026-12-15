import english from "./en.json";
import french from "./fr.json";
import german from "./de.json";

const catalogs = { en: english, fr: french, de: german };
const locales = { en: "en-GB", fr: "fr-FR", de: "de-DE" };
type Words = Record<string, string>;
type Values = Record<string, unknown>;
export function create(language: string, dictionary?: Words | null) {
  const lang = language === "en" || language === "fr" || language === "de" ? language : "es";
  const words: Words = lang === "es" ? {} : dictionary === undefined ? catalogs[lang] : dictionary ?? {};
  function tr(key: string, values?: Values) {
    const text = Object.hasOwn(words, key) ? words[key] : key;
    return values
      ? text.replace(/\{(\w+)\}/g, (mark, name) => (Object.hasOwn(values, name) ? String(values[name]) : mark))
      : text;
  }
  const trn = (n: number, one: string, many: string, values?: Values) =>
    tr(n === 1 ? one : many, { n, ...values });
  const locale = (spanish = "es") => (lang === "es" ? spanish : locales[lang]);
  return { lang, tr, trn, locale };
}
export const TripI18n = create(typeof document === "undefined" ? "es" : document.documentElement.lang);
export const { lang, tr, trn, locale } = TripI18n;
