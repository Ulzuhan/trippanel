import type { MailHeader, Mail } from "./model";

export type InboxFilter = "all" | "pending" | "repeats" | "alerts" | "done";
export const isAlert = (r: MailHeader) => r.state === "price-alert" || r.state === "seat-alert";
export const needsReview = (r: MailHeader) =>
  !r.historical && ["proposal", "conflict", "ambiguous", "review"].includes(r.state);
export const hasCopies = (r: MailHeader) => r.state === "duplicate" || !!r.repeats;

export function matchesFilter(r: MailHeader, category: InboxFilter) {
  switch (category) {
    case "all":
      return true;
    case "pending":
      return needsReview(r);
    case "repeats":
      return hasCopies(r);
    case "alerts":
      return isAlert(r);
    case "done":
      return !needsReview(r) && !isAlert(r);
  }
}

export const searchText = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[\s→–—-]+/gu, " ")
    .trim();

export function matchesSearch(haystack: string, search: string) {
  // “TPF 204” on a ticket and “TPF204” in a message are the same search.
  return haystack.includes(search) || haystack.replaceAll(" ", "").includes(search.replaceAll(" ", ""));
}

export function mailHeadcounts(receipt: Pick<Mail, "subject" | "body">) {
  // Compara solo cantidades explícitas de esta fuente privada. No deduce quién viaja.
  const text = receipt.subject + "\n" + receipt.body;
  const counts = new Set<number>();
  const headcount =
    /^(?:(?:número de|n[º°.] de|number of|nombre de|anzahl der|total de|total)\s+)?(?:viajeros|pasajeros|ocupantes|huéspedes|personas|plazas(?: reservadas)?|comensales|party size|passengers|guests|travell?ers|passagers|voyageurs|personnes|gäste|personen|passagiere|reisenden?)\s*[:=]\s*([1-9]\d{0,2})$/iu;
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    const match =
      value.match(headcount) ||
      value.match(
        /^([1-9]\d{0,2})\s+(?:viajer[oa]s?|pasajer[oa]s?|huéspedes|huésped|personas?|travell?ers?|passengers?|guests?|voyageurs?|personnes?|passagers?|gäste|gast|personen|reisende)$/iu,
      );
    if (match) counts.add(Number(match[1]));
  }
  return [...counts].sort((a, b) => a - b).map(String);
}
