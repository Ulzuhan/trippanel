import type { Booking, Cost, Trip } from "./model";
import type { ShareText } from "./share-cost-copy";
import { workspace } from "./workspace";
import { lang, locale } from "./i18n";
import { forgetAccount } from "./account";
import { parseCents, type Kind, type Draft } from "./share-cost-draft";
export { kinds, parseCents, type Kind, type Draft } from "./share-cost-draft";

export type Member = { id: string; name: string; mine: boolean };
export type Group = {
  id: string;
  name: string;
  currency: string;
  members: Member[];
  closed: boolean;
};
export type Selection = { groups: Group[]; currencies: string[] };
export type Review = {
  name: string;
  base: string;
  baseCents: number;
  rate: number;
  exact: boolean;
  before?: number;
  after?: number;
  members: Member[];
  description: string;
  shares: Record<string, number>;
  stamp: string;
};
export type Receipt = {
  group: string;
  name: string;
  expense: string;
  version: number;
  day: string;
  kind: Kind;
  cents: number;
  currency: string;
  base: string;
  baseCents: number;
  retired?: boolean;
  edited?: boolean;
};
type Result = Partial<Selection> & {
  quote?: Review;
  receipt?: Receipt;
  badges?: string[];
};
type Proof = { payload: string; proof: string; local?: string[] };
type Operation = "check" | "list" | "quote" | "confirm";
export type Job = {
  op: Operation;
  badges?: boolean;
  draft?: Draft;
  stamp?: string;
};
export type ShareIssue =
  | "signIn"
  | "mismatch"
  | "access"
  | "closedGroup"
  | "failed"
  | "reviewChanged"
  | "source"
  | "tooSmall"
  | "unpriced"
  | "wrongAmount"
  | "unsureText"
  | "disconnected";
const errors: Record<string, ShareIssue> = {
  login: "signIn",
  account: "mismatch",
  access: "access",
  closed: "closedGroup",
  expired: "reviewChanged",
  input: "wrongAmount",
  changed: "reviewChanged",
  people: "reviewChanged",
  tooSmall: "tooSmall",
  rate: "unpriced",
};
export class TransferError extends Error {
  constructor(readonly issue: ShareIssue) {
    super(issue);
  }
}
export function eligible(trip: Trip, c: Cost) {
  return (
    !!trip.tabUpOrigin &&
    !trip.demo &&
    c.owner === trip.me &&
    c.shared &&
    Number(c.amount) > 0
  );
}
export function category(b?: Booking): Kind {
  switch (b?.kind) {
    case "cruise":
      return "ferry";
    case "flight":
    case "ferry":
    case "activity":
    case "stay":
      return b.kind;
    case "restaurant":
      return "food";
    case "car":
    case "train":
    case "transfer":
      return "transport";
    default:
      return "other";
  }
}
export function tabUpLink(origin: string, receipt?: Receipt) {
  const u = new URL(
    receipt?.expense ? "/trip/" + encodeURIComponent(receipt.group) : "/",
    origin,
  );
  if (receipt?.expense) u.searchParams.set("expense", receipt.expense);
  u.searchParams.set("lang", lang);
  u.searchParams.set(
    "kc_theme",
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );
  return u.href;
}
export async function transfer(
  trip: Trip,
  cost: Cost,
  job: Job,
  signal: AbortSignal,
): Promise<Result> {
  const origin = trip.tabUpOrigin;
  const activeSession = workspace.viewSession;
  if (
    !origin ||
    !eligible(trip, cost) ||
    !activeSession ||
    !workspace.accountMode ||
    !workspace.signedIn
  )
    throw new TransferError("source");
  let sent = false;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = window.setTimeout(cancel, 18000);
  signal.addEventListener("abort", cancel, { once: true });
  const active = () => {
    if (
      controller.signal.aborted ||
      signal.aborted ||
      activeSession !== workspace.viewSession ||
      trip.id !== workspace.trip?.id ||
      workspace.trip?.me !== trip.me
    )
      throw Error("inactive");
  };
  try {
    active();
    if (!navigator.onLine) throw new TransferError("disconnected");
    const options = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      cache: "no-store",
      redirect: "error",
    } as const;
    const src = await fetch(
      "/api/trips/" +
        encodeURIComponent(trip.id) +
        "/tabup/" +
        encodeURIComponent(cost.id),
      {
        ...options,
        referrerPolicy: "strict-origin",
        credentials: "same-origin",
        body: JSON.stringify({
          ...job.draft,
          op: job.op,
          stamp: job.stamp,
          badges: job.badges,
        }),
      },
    );
    active();
    if (src.status === 401) forgetAccount();
    if (!src.ok)
      throw new TransferError(
        [401, 403, 404, 409].includes(src.status)
          ? "source"
          : src.status === 400
            ? "wrongAmount"
            : "failed",
      );
    const { payload, proof, local } = (await src.json()) as Proof;
    active();
    sent = job.op === "confirm";
    // Strictly the signed projection. In particular, the optional list of
    // local cost IDs never crosses the TripPanel origin.
    const resp = await fetch(origin + "/api/trippanel", {
      ...options,
      mode: "cors",
      credentials: "include",
      referrerPolicy: "strict-origin-when-cross-origin",
      body: JSON.stringify({ payload, proof }),
    });
    const data = (await resp.json()) as Result & {
      error?: string;
      linked?: number[];
    };
    active();
    if (!resp.ok)
      throw new TransferError(
        (data.error && errors[data.error]) ||
          (sent && resp.status >= 500 ? "unsureText" : "failed"),
      );
    if (sent && !data.receipt) throw new TransferError("unsureText");
    if (local && data.linked)
      data.badges = data.linked.map((i) => local[i]).filter(Boolean);
    return data;
  } catch (err) {
    if (err instanceof TransferError) throw err;
    throw new TransferError(
      sent ? "unsureText" : navigator.onLine ? "failed" : "disconnected",
    );
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

export const amountText = (n: string) =>
  lang === "en" ? n : n.replace(".", ",");
export function money(value: number | string, currency: string) {
  const s = String(value);
  const digits = Math.min(4, Math.max(s.split(".")[1]?.length || 0, 2));
  const code = currency === "EUR" ? "€" : currency;
  return (
    new Intl.NumberFormat(locale(), {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(Number(value)) +
    "\u00a0" +
    code
  );
}
export function minor(value: number, currency: string) {
  return money(value / 100, currency);
}
export function invalid(
  d: Draft,
  g: Group | undefined,
  codes: string[],
): ShareText | null {
  if (!g) return "noGroup";
  if (g.closed) return "closedGroup";
  if (!codes.includes(d.currency)) return "incompatible";
  const cents = parseCents(d.amount, d.currency);
  if (!cents) return "wrongAmount";
  if (!g.members.some((m) => m.id === d.payer)) return "noPayer";
  if (
    !d.people.length ||
    new Set(d.people).size !== d.people.length ||
    !d.people.every((id) => g.members.some((m) => m.id === id))
  )
    return "noParticipants";
  if (g.currency === d.currency && cents < d.people.length) return "tooSmall";
  return null;
}
export const sourceGroup = (g: Group | undefined) => ({
  group: g?.id || "",
  payer: g?.members.find((m) => m.mine)?.id || "",
  people: g?.members.map((m) => m.id) || [],
});
export function initialDraft(cost: Cost, kind: Kind, g?: Group): Draft {
  return {
    amount: amountText(cost.amount),
    version: cost.version,
    currency: cost.currency,
    kind,
    ...sourceGroup(g),
  };
}
