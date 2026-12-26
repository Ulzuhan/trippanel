import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Cost, type Trip } from "./model";
import { dialog, workspace } from "./workspace";
import { useDialogData } from "./dialog";
import { Action } from "./ui";
import { Icon } from "./Icon";
import { label as t, type ShareText } from "./share-cost-copy";
import { slot, recall, remember, type Saved } from "./share-cost-draft";
import {
  type Draft,
  type Job,
  type Review,
  type Receipt,
  type Selection,
  category,
  eligible,
  initialDraft,
  invalid,
  minor,
  money,
  tabUpLink,
  transfer,
  TransferError,
} from "./share-cost";
import {
  CostIcon,
  dateLabel,
  Hero,
  Ticket,
  Notice,
  Editor,
  Balance,
  ReviewCard,
} from "./ShareCostCards";
import { tr } from "./i18n";

type Stage = "cost" | "split" | "review" | "sent" | "pending";
const byOwner = (trip: Trip, cost: Cost) => (cost.owner === trip.me ? 0 : 1);
function rows(trip: Trip, shared: boolean) {
  return trip.costs.entries
    .filter((c) => c.shared === shared)
    .sort(
      (a, b) =>
        byOwner(trip, a) - byOwner(trip, b) || b.day.localeCompare(a.day),
    );
}
const mobile = () => window.matchMedia("(max-width: 759px)").matches;
function focusStep() {
  requestAnimationFrame(() => {
    const target =
      dialog.querySelector<HTMLElement>(".tp-transfer [data-step-heading]") ||
      dialog.querySelector<HTMLElement>("#dialog-title");
    if (dialog.open && target) {
      target.focus({ preventScroll: true });
      dialog.scrollTop = 0;
    }
  });
}
function action(
  key: ShareText,
  onClick: () => void,
  disabled = false,
  style = "ct-primary",
  icon = "arrow",
) {
  return (
    <button
      type="button"
      data-transfer={key}
      className={style}
      onClick={onClick}
      disabled={disabled}
    >
      {t(key)}
      {icon && <Icon name={icon} />}
    </button>
  );
}

export function ShareCost({
  initial,
  scope,
}: {
  initial: Trip;
  scope: string;
}) {
  const trip = useDialogData(initial, async () => workspace.trip || initial);
  const [shared, setShared] = useState(scope === "shared");
  const entries = rows(trip, shared);
  const [selected, select] = useState(
    () =>
      entries.find((c) =>
        recall(slot(workspace.viewSession, trip, c), c.version),
      )?.id || entries[0]?.id,
  );
  const cost = entries.find((c) => c.id === selected) || entries[0];
  const bookings = new Map(trip.bookings.map((b) => [b.id, b]));
  const [detail, show] = useState(false);
  const [stage, switchTo] = useState<Stage>("cost");
  const [linked, setLinked] = useState<string[]>([]);
  const editing = stage === "split" || stage === "review";
  const totals = Object.entries(
    trip.costs.totals[shared ? "shared" : "personal"],
  );
  const key = cost && slot(workspace.viewSession, trip, cost);
  const choose = (c: Cost) => {
    select(c.id);
    show(true);
    switchTo("cost");
    if (mobile()) focusStep();
  };
  const toggle = (s: boolean) => {
    setShared(s);
    show(false);
    switchTo("cost");
    select(rows(trip, s)[0]?.id);
  };
  const back = () => {
    switchTo("cost");
    show(false);
    requestAnimationFrame(() =>
      dialog
        .querySelector<HTMLButtonElement>(".ct-row[aria-pressed=true]")
        ?.focus(),
    );
  };
  const next = (s: Stage) => {
    switchTo(s);
    show(true);
    focusStep();
  };
  const onStatus = (ids: string[], replace = false) =>
    setLinked((prev) => [...new Set(replace ? ids : [...prev, ...ids])]);
  useLayoutEffect(() => {
    switchTo("cost");
  }, [key, cost?.version]);
  if (!trip.tabUpOrigin || trip.me !== initial.me)
    return (
      <Notice icon="alert" error>
        {t("source")}
      </Notice>
    );
  return (
    <div
      className={
        "tp-transfer" +
        (detail ? " show-detail" : "") +
        (editing ? " wizard" : "")
      }
      data-phase={stage}
    >
      {!editing && <Hero trip={trip} />}
      <div className="ct-grid">
        {!editing && (
          <section className="ct-list-pane">
            <div className="ct-line ct-list-tools">
              <h3>{t("costs")}</h3>
              <div
                className="ct-toggle"
                role="group"
                aria-label={t("visibility")}
              >
                <button
                  type="button"
                  aria-pressed={shared}
                  data-transfer="group"
                  onClick={() => toggle(true)}
                >
                  <Icon name="users" />
                  {t("together")}
                </button>
                <button
                  type="button"
                  aria-pressed={!shared}
                  data-transfer="personal"
                  onClick={() => toggle(false)}
                >
                  <Icon name="lock" />
                  {t("own")}
                </button>
              </div>
            </div>
            {entries.length ? (
              <div className="ct-card ct-list">
                {entries.map((c) => {
                  const b = bookings.get(c.booking),
                    k = category(b);
                  const author = trip.members.find(
                    (m) => m.id === c.owner,
                  )?.name;
                  const saved = recall(
                    slot(workspace.viewSession, trip, c),
                    c.version,
                  );
                  const status = saved?.pending
                    ? "pending"
                    : linked.includes(c.id)
                      ? "linked"
                      : saved
                        ? "draft"
                        : null;
                  return (
                    <button
                      key={c.id}
                      className="ct-row"
                      data-cost={c.id}
                      type="button"
                      aria-pressed={c === cost}
                      onClick={() => choose(c)}
                    >
                      <CostIcon kind={shared ? k : "private"} />
                      <span className="ct-entry">
                        <b>{c.name}</b>
                        <small>
                          {[
                            shared ? t(k) : t("private"),
                            dateLabel(c.day, false),
                            c.owner !== trip.me && author,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                      </span>
                      <span className="ct-value">
                        <b>{money(c.amount, c.currency)}</b>
                        {status && (
                          <small
                            className={
                              status === "linked" ? "ct-pos" : "ct-mark"
                            }
                          >
                            {status === "linked" && <Icon name="check" />}
                            {t(status)}
                          </small>
                        )}
                      </span>
                      <Icon name="chevron" />
                    </button>
                  );
                })}
                <div className="ct-totals ct-line">
                  <span>{t(shared ? "groupTotal" : "privateTotal")}</span>
                  <b>
                    {totals
                      .map(([code, value]) => money(value, code))
                      .join(" · ")}
                  </b>
                </div>
              </div>
            ) : (
              <div className="ct-card ct-pad">
                {shared
                  ? tr("Aún no hay costes compartidos.")
                  : tr("Aún no tienes costes personales.")}
              </div>
            )}
            <Action
              action="new-cost"
              id={shared ? "shared" : "personal"}
              label={
                shared
                  ? tr("Añadir coste compartido")
                  : tr("Añadir coste personal")
              }
              className="ct-sub ct-add"
              symbol="plus"
            />
          </section>
        )}
        {cost && (
          <TransferPanel
            key={key + "." + cost.version}
            trip={trip}
            cost={cost}
            stage={stage}
            next={next}
            back={back}
            onStatus={onStatus}
          />
        )}
      </div>
    </div>
  );
}

type PanelProps = {
  trip: Trip;
  cost: Cost;
  stage: Stage;
  next: (stage: Stage) => void;
  back: () => void;
  onStatus: (ids: string[], replace?: boolean) => void;
};
function TransferPanel({
  trip,
  cost,
  stage,
  next,
  back,
  onStatus,
}: PanelProps) {
  const key = slot(workspace.viewSession, trip, cost);
  const b = trip.bookings.find((r) => r.id === cost.booking),
    kind = category(b);
  const origin = trip.tabUpOrigin!;
  const [saved, setSaved] = useState<Saved | null>(() =>
    recall(key, cost.version),
  );
  const [draft, setDraft] = useState<Draft>(
    () => saved?.draft || initialDraft(cost, kind),
  );
  const [catalogue, setCatalogue] = useState<Selection>({
    groups: [],
    currencies: [],
  });
  const [quote, setQuote] = useState<Review>();
  const [receipt, setReceipt] = useState<Receipt>();
  const [busy, working] = useState<Job["op"] | null>(null);
  const [error, setError] = useState<ShareText | null>(null);
  const [noted, notice] = useState<ShareText | null>(null);
  const [offline, setOffline] = useState(!navigator.onLine);
  const [persistent, persist] = useState(true);
  const [switched, setSwitched] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController | null>(null);
  const current = useRef<Job["op"] | null>(null);
  const group = catalogue.groups.find((g) => g.id === draft.group);
  const editing = stage === "split" || stage === "review";
  const pending =
    (!!saved?.pending && busy !== "confirm") || stage === "pending";
  const canShare = eligible(trip, cost);
  const originalSession = useRef(workspace.viewSession);
  const problems = invalid(draft, group, catalogue.currencies);
  function keep(d: Draft | null, pending = false) {
    if (originalSession.current !== workspace.viewSession) return;
    const ok = remember(key, d, pending);
    persist(ok);
    setSaved(d ? { draft: d, at: Date.now(), pending } : null);
  }
  function change(patch: Partial<Draft>) {
    const d = { ...draft, ...patch };
    setDraft(d);
    keep(d);
    setError(null);
    notice(null);
    setQuote(undefined);
  }
  function onGroup(id: string) {
    setSwitched(true);
    change({ group: id, payer: "", people: [] });
  }
  function restore(list: Selection, note?: ShareText) {
    setCatalogue(list);
    setQuote(undefined);
    if (!list.groups.length) {
      setError("missingGroup");
      if (editing) next("cost");
      return;
    }
    const matched = list.groups.filter(
      (g) =>
        !g.closed &&
        g.name.trim().toLocaleLowerCase() ===
          trip.title.trim().toLocaleLowerCase(),
    );
    const only =
      matched.length === 1
        ? matched[0]
        : list.groups.length === 1
          ? list.groups[0]
          : undefined;
    const old = saved?.draft.version === cost.version ? saved?.draft : null;
    const chosen = old ? list.groups.find((g) => g.id === old.group) : only;
    let d = initialDraft(cost, kind, chosen);
    if (old) {
      const ids = chosen?.members.map((m) => m.id) || [];
      const valid =
        chosen &&
        (!old.payer || ids.includes(old.payer)) &&
        old.people.every((p) => ids.includes(p));
      d = valid
        ? old
        : { ...old, group: chosen?.id || "", payer: "", people: [] };
      if (!valid && old.group) note = "reviewChanged";
    }
    setDraft(d);
    keep(d);
    notice(note || null);
    next("split");
  }
  async function run(job: Job, quiet = false) {
    if (current.current && current.current !== "check") return;
    if (current.current === "check" && !quiet && pending) return;
    controller.current?.abort();
    const ctrl = new AbortController();
    controller.current = ctrl;
    current.current = job.op;
    working(job.op);
    if (!quiet) {
      setError(null);
      notice(null);
    }
    if (job.op === "confirm") keep(draft, true);
    const alive = () =>
      !ctrl.signal.aborted &&
      controller.current === ctrl &&
      section.current?.isConnected &&
      dialog.open;
    try {
      const data = await transfer(trip, cost, job, ctrl.signal);
      if (!alive()) return;
      if (job.badges) onStatus(data.badges || [], true);
      if (data.receipt) {
        keep(null);
        setReceipt(data.receipt);
        if (!data.receipt.retired) onStatus([cost.id]);
        if (!quiet) {
          notice(
            job.op === "confirm" ? "success" : pending ? "verified" : "once",
          );
          next("sent");
        }
        return;
      }
      if (job.op === "check") {
        if (!quiet) {
          keep(saved?.draft.version === cost.version ? saved.draft : null);
          setQuote(undefined);
          notice("notFound");
          next("cost");
        }
      } else if (job.op === "list" && data.groups && data.currencies)
        restore({ groups: data.groups, currencies: data.currencies });
      else if (data.quote) {
        setQuote(data.quote);
        next("review");
      } else setError("failed");
    } catch (err) {
      if (!alive() || quiet) return;
      const issue = err instanceof TransferError ? err.issue : "failed";
      if (issue === "unsureText") {
        setQuote(undefined);
        setError(null);
        next("pending");
        return;
      }
      if (job.op === "confirm") keep(draft);
      if (
        [
          "source",
          "access",
          "signIn",
          "mismatch",
          "reviewChanged",
          "closedGroup",
        ].includes(issue)
      ) {
        setQuote(undefined);
        setCatalogue({ groups: [], currencies: [] });
        next("cost");
      } else if (job.op === "confirm") {
        setQuote(undefined);
        next("split");
      }
      setError(issue);
    } finally {
      if (alive()) {
        working(null);
        current.current = null;
      }
    }
  }
  useEffect(() => {
    const node = section.current!;
    // The native dialog also replaces its React host on Edit and sign-out.
    // Cancel any pending read or hand-off as soon as that host disappears.
    const network = () => {
      setOffline(!navigator.onLine);
      if (navigator.onLine) {
        notice("online");
        setError(null);
      }
    };
    const close = () => {
      controller.current?.abort();
      observer.disconnect();
      window.removeEventListener("online", network);
      window.removeEventListener("offline", network);
      dialog.removeEventListener("close", close);
    };
    const observer = new MutationObserver(() => {
      if (!node.isConnected) close();
    });
    observer.observe(dialog, { childList: true, subtree: true });
    window.addEventListener("online", network);
    window.addEventListener("offline", network);
    dialog.addEventListener("close", close);
    if (canShare && !saved?.pending && navigator.onLine)
      void run({ op: "check", badges: true }, true);
    return close;
  }, []);
  function proceed() {
    if (problems) {
      setError(problems);
      return;
    }
    void run({ op: "quote", draft });
  }
  function edit() {
    setQuote(undefined);
    setError(null);
    next("split");
  }
  function leave() {
    setError(null);
    notice(null);
    setQuote(undefined);
    next("cost");
  }
  function discard() {
    keep(null);
    setDraft(initialDraft(cost, kind));
    leave();
  }
  const openLink = (r?: Receipt) => (
    <a
      className={r ? "ct-tab-link" : "ct-sub"}
      href={tabUpLink(origin, r)}
      target="_blank"
      rel="noopener noreferrer"
      data-transfer={r ? "openTab" : "open"}
    >
      {t(r ? "openTab" : "open")}
      <Icon name="upRight" />
    </a>
  );
  const accountError =
    error === "signIn" || error === "mismatch" || error === "missingGroup";
  const warning = (
    <>
      {" "}
      {error && (
        <Notice icon="alert" error>
          {t(error)} {accountError && openLink()}
        </Notice>
      )}
      {noted && noted !== "success" && noted !== "once" && !offline && (
        <Notice icon="info">{t(noted)}</Notice>
      )}
      {offline && (
        <Notice icon="offline">
          {t(saved && persistent ? "offlineNote" : "disconnected")}
        </Notice>
      )}
      {!persistent && saved && <Notice icon="info">{t("deviceOnly")}</Notice>}
    </>
  );
  const buttonBusy = busy !== null && busy !== "check";
  const unshareable = !cost.shared
    ? "personal"
    : cost.owner !== trip.me
      ? "restricted"
      : "refund";
  const review = stage === "review" && quote;
  return (
    <div
      ref={section}
      aria-busy={busy !== null}
      className={editing ? "ct-work" : "ct-detail"}
    >
      {editing ? (
        <>
          <div className="ct-line ct-steps">
            <button
              className="ct-sub"
              data-transfer="back"
              disabled={buttonBusy}
              onClick={review ? edit : leave}
            >
              <Icon name="arrow" />
              {t(review ? "step1" : "costs")}
            </button>
            <span>
              <b className={review ? "ok" : ""}>
                {review ? <Icon name="check" /> : "1"}
              </b>
              <span>{t("step1")}</span>
              <i />
              <b className={review ? "live" : ""}>2</b>
              <span>{t("step2")}</span>
            </span>
          </div>
          <div className="ct-aside">
            <Ticket trip={trip} cost={cost} b={b} compact />
            {review && <Balance q={review} />}
            <Notice>{t("hidden")}</Notice>
          </div>
          <div className="ct-card ct-pad ct-form">
            {review ? (
              <ReviewCard
                q={review}
                d={draft}
                cost={cost}
                disabled={buttonBusy}
                edit={edit}
              />
            ) : (
              <Editor
                group={group}
                groups={catalogue.groups}
                d={draft}
                onGroup={onGroup}
                change={change}
                disabled={buttonBusy}
                cost={cost}
                codes={catalogue.currencies}
                switched={switched}
                proceed={proceed}
              />
            )}
            {review && (
              <div className="ct-small-balance">
                <details>
                  <summary>
                    {t("previewBalance")}
                    <Icon name="chevron" />
                  </summary>
                  <Balance q={review} />
                </details>
              </div>
            )}
            <div className="ct-footer" aria-live="polite">
              {review ? (
                <Notice icon="users">{t("visible")}</Notice>
              ) : (
                <Notice icon="guard">
                  {t("quoteHelp")}
                  <span className="ct-only-phone"> {t("hidden")}</span>
                </Notice>
              )}
              {warning}
              <div className="ct-buttons">
                {review
                  ? action(
                      busy === "confirm" ? "sending" : "send",
                      () =>
                        void run({ op: "confirm", draft, stamp: review.stamp }),
                      buttonBusy || offline,
                      "ct-primary",
                      "upRight",
                    )
                  : action(
                      busy === "quote" ? "loading" : "next",
                      proceed,
                      buttonBusy || offline || !!group?.closed,
                    )}
                {!review && (
                  <button
                    type="button"
                    className="ct-sub ct-discard"
                    disabled={buttonBusy}
                    onClick={discard}
                    data-transfer="discard"
                  >
                    {t("discard")}
                  </button>
                )}
              </div>
            </div>
          </div>
        </>
      ) : (
        <>
          <button
            className="ct-sub ct-return"
            data-transfer="return"
            onClick={back}
          >
            <Icon name="arrow" />
            {t("costs")}
          </button>
          <Ticket trip={trip} cost={cost} b={b}>
            <div className="ct-intent ct-pad" aria-live="polite">
              <div className="ct-brand">
                <CostIcon kind="tabUp" />
                <div>
                  <h3 tabIndex={-1} data-step-heading>
                    {receipt?.retired
                      ? t("shared")
                      : receipt
                        ? t("saved")
                        : pending
                          ? t("unsure")
                          : "TabUp"}
                  </h3>
                  <small>
                    {!canShare
                      ? t(unshareable)
                      : receipt?.retired
                        ? t("retired")
                        : receipt
                          ? receipt.name
                          : pending
                            ? t("unsureText")
                            : t("how")}
                  </small>
                </div>
              </div>
              {canShare && (
                <>
                  {warning}
                  {receipt ? (
                    !receipt.retired && (
                      <>
                        <div className="ct-line ct-confirmed">
                          <span>{t("originalSent")}</span>
                          <b>
                            {minor(receipt.cents, receipt.currency)}
                            {receipt.currency !== receipt.base &&
                              " · " + minor(receipt.baseCents, receipt.base)}
                          </b>
                        </div>
                        {receipt.version !== cost.version ? (
                          <Notice icon="alert">
                            <b>{t("changed")}. </b>
                            {t("correction")}
                          </Notice>
                        ) : receipt.edited ? (
                          <Notice icon="info">{t("edited")}</Notice>
                        ) : (
                          noted !== "verified" && (
                            <Notice icon="check">
                              {t(noted === "success" ? "success" : "once")}
                            </Notice>
                          )
                        )}
                        {openLink(receipt)}
                      </>
                    )
                  ) : error === "source" ? (
                    <Action
                      action="costs"
                      id="shared"
                      className="ct-primary"
                      label={t("refresh")}
                      symbol="sync"
                    />
                  ) : pending ? (
                    action(
                      busy === "check" ? "verifying" : "check",
                      () => void run({ op: "check" }),
                      !!busy || offline,
                      "ct-primary",
                      "sync",
                    )
                  ) : (
                    action(
                      busy === "list"
                        ? "loading"
                        : error
                          ? "retry"
                          : saved
                            ? "resume"
                            : "start",
                      () => void run({ op: "list" }),
                      buttonBusy || offline,
                    )
                  )}
                </>
              )}
            </div>
          </Ticket>
          {canShare && <Notice>{t("oneWay")}</Notice>}
        </>
      )}
    </div>
  );
}
