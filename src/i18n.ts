import english from "./en.json";

type Words = Record<string, string>;
type Values = Record<string, unknown>;
export function create(language: string, dictionary?: Words | null) {
  const lang = language === "en" ? "en" : "es";
  const words = lang === "en" && dictionary ? dictionary : {};
  function tr(key: string, values?: Values) {
    const text = Object.hasOwn(words, key) ? words[key] : key;
    return values
      ? text.replace(/\{(\w+)\}/g, (mark, name) => (Object.hasOwn(values, name) ? String(values[name]) : mark))
      : text;
  }
  const trn = (n: number, one: string, many: string, values?: Values) =>
    tr(n === 1 ? one : many, { n, ...values });
  const locale = (spanish = "es") => (lang === "en" ? "en-GB" : spanish);
  return { lang, tr, trn, locale };
}
export const TripI18n = create(typeof document === "undefined" ? "es" : document.documentElement.lang, english);
export const { lang, tr, trn, locale } = TripI18n;
