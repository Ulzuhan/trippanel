import { type ReactNode } from "react";
import type { Booking, Cost, Trip } from "./model";
import { locale, tr } from "./i18n";
import { label as t } from "./share-cost-copy";
import {
  type Draft,
  type Group,
  type Kind,
  type Member,
  type Review,
  category,
  kinds,
  minor,
  money,
  parseCents,
} from "./share-cost";
import { Icon } from "./Icon";
import { Action } from "./ui";

export const dateLabel = (day: string, year = true) =>
  new Date(day + "T12:00:00Z").toLocaleDateString(locale(), {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: year ? "numeric" : undefined,
  });
export function CostIcon({ kind }: { kind: Kind | "tabUp" | "private" }) {
  const symbol =
    (
      {
        food: "restaurant",
        transport: "car",
        other: "costs",
        private: "lock",
      } as Record<string, string>
    )[kind] || kind;
  return (
    <span className={"ct-icon k-" + kind}>
      <Icon name={symbol} />
    </span>
  );
}
export function Avatar({ name, i }: { name: string; i: number }) {
  return (
    <span className={"ct-face color-" + (i % 6)} aria-hidden="true">
      {Array.from(name.trim())[0]?.toUpperCase() || "•"}
    </span>
  );
}
export function Person({
  person,
  members,
}: {
  person: Member;
  members: Member[];
}) {
  return (
    <span className="ct-person">
      <Avatar
        name={person.name}
        i={members.findIndex((m) => m.id === person.id)}
      />
      <b>{person.name}</b>
      {person.mine && <small>{t("you")}</small>}
    </span>
  );
}
export function Hero({
  trip,
  compact = false,
}: {
  trip: Trip;
  compact?: boolean;
}) {
  const dates = trip.bookings
    .flatMap((b) => [b.date, b.arriveDate, b.checkOutDate])
    .filter(Boolean)
    .sort();
  const end = dates.at(-1);
  const period =
    end && end > trip.date
      ? new Intl.DateTimeFormat(locale(), {
          dateStyle: "medium",
          timeZone: "UTC",
        }).formatRange(
          new Date(trip.date + "T12:00Z"),
          new Date(end + "T12:00Z"),
        )
      : dateLabel(trip.date);
  const people = trip.members.filter((m) => !m.withdrawn);
  const coast =
    /filipinas|philippin/i.test(trip.title) || trip.timezone === "Asia/Manila";
  return (
    <div
      className={
        "ct-hero" + (compact ? " short" : "") + (coast ? " coast" : "")
      }
    >
      <strong>{trip.title}</strong>
      {!compact && (
        <div className="ct-meta">
          <span>
            <Icon name="calendar" />
            {period}
          </span>
          <span
            className="ct-cast"
            role="group"
            aria-label={people.map((m) => m.name).join(", ")}
          >
            {people.slice(0, 5).map((p, i) => (
              <Avatar name={p.name} i={i} key={p.id} />
            ))}
            <span>
              {tr("Grupo")} · {people.length}
            </span>
          </span>
        </div>
      )}
      {compact && <span>{t("costs")}</span>}
    </div>
  );
}
export function Ticket({
  trip,
  cost,
  b,
  compact = false,
  children,
}: {
  trip: Trip;
  cost: Cost;
  b?: Booking;
  compact?: boolean;
  children?: ReactNode;
}) {
  const k = category(b),
    a = b?.private;
  const route = b?.from && b.to && b.from !== b.to;
  const mayEdit = trip.me === cost.owner;
  const title = k === "other" ? tr("Concepto") : t(k);
  return (
    <article
      className={"ct-card ct-ticket" + (compact ? " compact" : "")}
      aria-label={t("costDetail")}
    >
      {compact && <Hero trip={trip} compact />}
      <div className="ct-pad">
        <div className="ct-line ct-ident">
          <span>
            <CostIcon kind={cost.shared ? k : "private"} />
            {title}
          </span>
          <time dateTime={cost.day}>
            <Icon name="calendar" />
            {dateLabel(cost.day)}
          </time>
        </div>
        {route ? (
          <div className="ct-route">
            <div>
              <strong>{b.from}</strong>
              {b.depart && <small>{b.depart}</small>}
            </div>
            <div className="ct-leg">
              <i />
              <Icon name={k === "transport" ? "car" : k} />
              <i />
            </div>
            <div>
              <strong>{b.to}</strong>
              {b.arrive && <small>{b.arrive}</small>}
            </div>
          </div>
        ) : (
          <div className="ct-place">
            <strong>{cost.name}</strong>
            {b && (b.location !== cost.name || b.checkIn) && (
              <small>
                {[b.location !== cost.name && b.location, b.checkIn]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            )}
          </div>
        )}
      </div>
      <div className="ct-cut" />
      <div className="ct-pad ct-ticket-foot">
        <div className="ct-line">
          <span>{t("fare")}</span>
          <strong data-original>{money(cost.amount, cost.currency)}</strong>
        </div>
        <div className="ct-tools">
          <details>
            <summary>
              <Icon name="lock" />
              {t("confidential")}
              <Icon name="chevron" />
            </summary>
            <dl>
              {[
                [tr("Concepto"), cost.name],
                [t("by"), trip.members.find((m) => m.id === cost.owner)?.name],
                [
                  tr("Reserva"),
                  [b?.provider, b?.flightNumber || b?.ship]
                    .filter(Boolean)
                    .join(" · "),
                ],
                [t("code"), a?.locator],
                [t("ticket"), a?.attachment],
                [t("note"), a?.note],
              ].map(([k, v]) =>
                v ? (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ) : null,
              )}
            </dl>
          </details>
          {!compact && mayEdit && (
            <Action
              action="edit-cost"
              id={cost.id}
              label={t("editCost")}
              symbol="edit"
              className="ct-sub"
            />
          )}
        </div>
      </div>
      {children}
    </article>
  );
}
export function Notice({
  children,
  icon = "guard",
  error = false,
}: {
  children: ReactNode;
  icon?: string;
  error?: boolean;
}) {
  return (
    <div
      className={"ct-note" + (error ? " warn" : "")}
      role={error ? "alert" : undefined}
    >
      <Icon name={icon} />
      <div>{children}</div>
    </div>
  );
}

export function Editor({
  group,
  groups,
  codes,
  d,
  change,
  onGroup,
  switched,
  disabled,
  cost,
  proceed,
}: {
  group?: Group;
  groups: Group[];
  codes: string[];
  d: Draft;
  change: (patch: Partial<Draft>) => void;
  onGroup: (id: string) => void;
  switched: boolean;
  disabled: boolean;
  cost: Cost;
  proceed: () => void;
}) {
  const currencyOK = codes.includes(d.currency);
  const same = group?.currency === d.currency;
  const cents = currencyOK ? parseCents(d.amount, d.currency) : null;
  const isAll = d.people.length === group?.members.length;
  const ordered = group?.members.filter((p) => d.people.includes(p.id)) || [];
  return (
    <>
      <div className="ct-line">
        <h3 tabIndex={-1} data-step-heading>
          <CostIcon kind="tabUp" />
          {t("step1")}
        </h3>
      </div>
      <fieldset className="ct-fields" disabled={disabled}>
        <label className="ct-group">
          {t("target")}
          <select
            data-field="group"
            value={d.group}
            onChange={(e) => onGroup(e.target.value)}
          >
            <option value="">{t("choose")}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name} · {g.currency}
                {g.closed ? " · " + t("closed") : ""}
              </option>
            ))}
          </select>
        </label>
        {group?.closed ? (
          <Notice icon="lock" error>
            {t("closedGroup")}
          </Notice>
        ) : (
          group && (
            <>
              <label className="ct-subject">
                {t("subject")}
                <select
                  data-field="kind"
                  value={d.kind}
                  onChange={(e) => change({ kind: e.target.value as Kind })}
                >
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {t(k)}
                    </option>
                  ))}
                </select>
              </label>
              <div className="ct-amount">
                <label>
                  {t("amount")}
                  <input
                    data-field="amount"
                    inputMode="decimal"
                    maxLength={16}
                    value={d.amount}
                    onChange={(e) => change({ amount: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        proceed();
                      }
                    }}
                  />
                </label>
                <label>
                  {t("currency")}
                  <select
                    data-field="currency"
                    value={d.currency}
                    onChange={(e) => change({ currency: e.target.value })}
                  >
                    {!currencyOK && (
                      <option value={d.currency} disabled>
                        {d.currency}
                      </option>
                    )}
                    {codes.map((c) => (
                      <option value={c} key={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {!currencyOK ? (
                <Notice icon="alert" error>
                  {t("incompatible")}
                </Notice>
              ) : (
                (cost.currency !== d.currency ||
                  (cents !== null &&
                    cents !== parseCents(cost.amount, cost.currency))) && (
                  <Notice icon="info">{t("different")}</Notice>
                )
              )}
              <label>
                {t("payer")}
                <select
                  data-field="payer"
                  value={d.payer}
                  onChange={(e) => change({ payer: e.target.value })}
                >
                  <option value="">{t("choose")}</option>
                  {group.members.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name}
                      {p.mine ? " · " + t("you") : ""}
                    </option>
                  ))}
                </select>
              </label>
              <div className="ct-line ct-subtitle">
                <b>
                  {t("people")} · {d.people.length}/{group.members.length}
                </b>
                <button
                  type="button"
                  className="ct-sub"
                  data-transfer="all"
                  onClick={() =>
                    change({
                      people: isAll ? [] : group.members.map((m) => m.id),
                    })
                  }
                >
                  {t(isAll ? "none" : "all")}
                </button>
              </div>
              {switched && !d.payer && !d.people.length && (
                <Notice icon="users">{t("groupSwitch")}</Notice>
              )}
              <div
                className="ct-participants"
                role="group"
                aria-label={t("people")}
              >
                {group.members.map((p) => {
                  const i = ordered.findIndex((m) => m.id === p.id);
                  return (
                    <label key={p.id} className="ct-check" data-picked={i >= 0}>
                      <input
                        type="checkbox"
                        checked={i >= 0}
                        onChange={(e) =>
                          change({
                            people: e.target.checked
                              ? [...d.people, p.id]
                              : d.people.filter((id) => id !== p.id),
                          })
                        }
                      />
                      <Person person={p} members={group.members} />
                      {i >= 0 && cents && same ? (
                        <span>
                          {minor(
                            Math.floor(cents / ordered.length) +
                              (i < cents % ordered.length ? 1 : 0),
                            d.currency,
                          )}
                        </span>
                      ) : null}
                    </label>
                  );
                })}
              </div>
              <div className="ct-hint">{t("membership")}</div>
            </>
          )
        )}
      </fieldset>
    </>
  );
}
export function Balance({ q }: { q: Review }) {
  function value(v: number, side: "before" | "after") {
    return (
      <div>
        <small>{t(side)}</small>
        <b>{t(!v ? "settled" : v < 0 ? "owe" : "theirs")}</b>
        <strong
          data-balance={side}
          className={v < 0 ? "ct-negative" : v > 0 ? "ct-pos" : ""}
        >
          {minor(Math.abs(v), q.base)}
        </strong>
      </div>
    );
  }
  return (
    <div className="ct-card ct-balance ct-pad">
      <b>
        <CostIcon kind="tabUp" />
        {t("previewBalance")}
      </b>
      {q.before !== undefined && q.after !== undefined ? (
        <div className="ct-line">
          {value(q.before, "before")}
          <Icon name="arrow" />
          {value(q.after, "after")}
        </div>
      ) : (
        <p>{t("unnamed")}</p>
      )}
    </div>
  );
}
export function ReviewCard({
  q,
  d,
  cost,
  edit,
  disabled,
}: {
  q: Review;
  d: Draft;
  cost: Cost;
  edit: () => void;
  disabled: boolean;
}) {
  const contributors = q.members.filter((m) => d.people.includes(m.id));
  const payer = q.members.find((p) => p.id === d.payer)!;
  const cents = parseCents(d.amount, d.currency)!;
  return (
    <>
      <h3 tabIndex={-1} data-step-heading>
        {t("receiptTitle")}
      </h3>
      <div className="ct-line ct-group-info">
        <b>
          <CostIcon kind="tabUp" />
          {q.name} · {q.base}
        </b>
        <button
          data-transfer="edit"
          className="ct-sub"
          onClick={edit}
          disabled={disabled}
        >
          <Icon name="edit" />
          {t("edit")}
        </button>
      </div>
      <div className="ct-summary">
        <div className="ct-line">
          <div className="ct-item">
            <CostIcon kind={d.kind} />
            <div>
              <b>{q.description}</b>
              <small>{dateLabel(cost.day)}</small>
            </div>
          </div>
          <div className="ct-end">
            <strong data-converted>{minor(q.baseCents, q.base)}</strong>
            {q.base !== d.currency && <small>{minor(cents, d.currency)}</small>}
          </div>
        </div>
        {q.base !== d.currency && (
          <small className="ct-rate">
            {t(q.exact ? "rate" : "estimated")} · 1 {q.base} ={" "}
            {new Intl.NumberFormat(locale(), {
              maximumSignificantDigits: 7,
            }).format(q.rate)}{" "}
            {d.currency}
          </small>
        )}
      </div>
      <div className="ct-line ct-paid">
        <span>{t("paid")}</span>
        <Person person={payer} members={q.members} />
      </div>
      <div className="ct-shares">
        <div className="ct-line">
          <b>{t("split")}</b>
          <span>
            <Icon name="users" /> {contributors.length}
          </span>
        </div>
        <div className="ct-strip" aria-hidden="true">
          {contributors.map((p) => (
            <i className={"color-" + (q.members.indexOf(p) % 6)} key={p.id} />
          ))}
        </div>
        {contributors.map((p) => (
          <div className="ct-line" data-share={p.name} key={p.id}>
            <Person person={p} members={q.members} />
            <b>{minor(q.shares[p.id], q.base)}</b>
          </div>
        ))}
        {q.baseCents % contributors.length !== 0 && (
          <Notice icon="info">{t("remainder")}</Notice>
        )}
      </div>
      {(d.currency !== cost.currency ||
        cents !== parseCents(cost.amount, cost.currency)) && (
        <Notice icon="info">{t("different")}</Notice>
      )}
    </>
  );
}
