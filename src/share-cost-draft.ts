import type { Cost, Trip } from "./model";

export const kinds = [
  "ferry",
  "flight",
  "stay",
  "transport",
  "food",
  "activity",
  "other",
] as const;
export type Kind = (typeof kinds)[number];
export type Draft = {
  group: string;
  people: string[];
  payer: string;
  kind: Kind;
  currency: string;
  amount: string;
  version: number;
};

export function parseCents(amount: string, currency: string): number | null {
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  const result = /^(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(amount.trim());
  if (!result) return null;
  const fraction = Number((result[2] || "").padEnd(2, "0"));
  const digits = new Intl.NumberFormat("en", {
    style: "currency",
    currency,
  }).resolvedOptions().maximumFractionDigits;
  if (digits === 0 && fraction !== 0) return null;
  const cents = Number(result[1]) * 100 + fraction;
  return cents > 0 && cents <= 1e11 ? cents : null;
}

const validID = (id: unknown) =>
  typeof id === "string" && /^[a-f0-9]{8,32}$/.test(id);
const optionalID = (id: unknown) => id === "" || validID(id);
function isDraft(d: Draft) {
  return (
    d &&
    optionalID(d.group) &&
    optionalID(d.payer) &&
    Number.isSafeInteger(d.version) &&
    d.version >= 0 &&
    kinds.includes(d.kind) &&
    Array.isArray(d.people) &&
    d.people.length <= 256 &&
    d.people.every(validID) &&
    new Set(d.people).size === d.people.length &&
    typeof d.amount === "string" &&
    d.amount.length <= 48 &&
    typeof d.currency === "string" &&
    /^[A-Z]{3}$/.test(d.currency)
  );
}

// A draft belongs only to this authenticated tab. No itineraries, member names,
// quotes, booking text or proofs are stored. Pending means "look it up", never
// "submit it on reconnect".
const prefix = "tp-cost-draft.v1.";
const ttl = 24 * 3600 * 1000;
export type Saved = { draft: Draft; pending: boolean; at: number };
export const slot = (session: string | null, trip: Trip, cost: Cost) =>
  prefix + [session, trip.id, trip.me, cost.id].join(".");
export function forgetDrafts(except?: string | null) {
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const k = sessionStorage.key(i);
      if (
        k?.startsWith(prefix) &&
        (!except || !k.startsWith(prefix + except + "."))
      )
        sessionStorage.removeItem(k);
    }
  } catch {
    /* Storage can be disabled. */
  }
}
export function recall(key: string, version: number): Saved | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const value = JSON.parse(raw) as Saved;
    const d = value?.draft;
    if (
      !isDraft(d) ||
      typeof value.pending !== "boolean" ||
      !Number.isSafeInteger(value.at) ||
      value.at > Date.now() + 60_000 ||
      value.at <= Date.now() - ttl ||
      (d.version !== version && !value.pending)
    ) {
      sessionStorage.removeItem(key);
      return null;
    }
    // Project only the supported properties when reading local storage.
    // Stored extras must never control the operation sent to the API.
    const { group, payer, people, kind, amount, currency } = d;
    return {
      at: value.at,
      pending: value.pending,
      draft: {
        group,
        payer,
        people,
        kind,
        amount,
        currency,
        version: d.version,
      },
    };
  } catch {
    remember(key, null);
    return null;
  }
}
export function remember(key: string, draft: Draft | null, pending = false) {
  try {
    if (!draft) sessionStorage.removeItem(key);
    else
      sessionStorage.setItem(
        key,
        JSON.stringify({ at: Date.now(), pending, draft }),
      );
    return true;
  } catch {
    return false;
  }
}
