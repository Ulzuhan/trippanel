import { TripI18n, tr } from "./i18n";
import { currentTrip, nameOf, me, workspace, dialog, route } from "./workspace";
import { longDate, titleOf, hourOf } from "./format";
import { button, form, control } from "./ui";
import { modal } from "./dialog";
import { ShareCost } from "./ShareCost";
import { type Cost, type Fields } from "./model";
import { api, ensure } from "./client";
import { type Editor } from "./forms";
import { refresh } from "./navigation";
let costCurrencies: Record<string, number>;
// Los importes llegan con punto decimal; en español se muestran con coma.
const costAmountText = (amount: string) => (TripI18n.lang === "en" ? amount : amount.replace(".", ","));
export function costList(scope: string) {
  const trip = currentTrip();
  if (trip.tabUpOrigin && workspace.accountMode && workspace.signedIn && !trip.demo && me().role !== "viewer") {
    return modal(tr("Costes del viaje"), <ShareCost initial={trip} scope={scope} />);
  }
  const shared = scope === "shared";
  const entries = currentTrip().costs.entries.filter((item) => item.shared === shared);
  const totals = Object.entries(currentTrip().costs.totals[scope]);
  const bookings = new Map(currentTrip().bookings.map((b) => [b.id, b]));
  const rows = entries.map((item) => {
    const booking = bookings.get(item.booking);
    const detail = [longDate(item.day), shared && nameOf(item.owner), booking && titleOf(booking)]
      .filter(Boolean)
      .join(" · ");
    return (
      <li key={item.id}>
        <div>
          <strong>{item.name}</strong>
          <small>{detail}</small>
        </div>
        <span className="cost-amount">
          {costAmountText(item.amount)} {item.currency}
        </span>
        {item.owner === currentTrip().me && me().role !== "viewer"
          ? button("edit-cost", tr("Editar coste"), "text-btn", item.id)
          : ""}
      </li>
    );
  });
  const totalRows = totals.map(([currency, amount]) => (
    <div key={currency}>
      <dt>{currency}</dt>
      <dd>{costAmountText(amount)}</dd>
    </div>
  ));
  modal(
    tr("Costes del viaje"),
    <>
      <div className="toggle">
        {button("costs", tr("Solo tú"), shared ? "" : "active", "personal", { pressed: !shared })}
        {button("costs", tr("Grupo"), shared ? "active" : "", "shared", { pressed: shared })}
      </div>
      {rows.length ? (
        <>
          <h3>{tr("Total por moneda")}</h3>
          <dl className="cost-totals">{totalRows}</dl>
          <ul className="cost-list">{rows}</ul>
        </>
      ) : (
        <p className="empty">
          {shared ? tr("Aún no hay costes compartidos.") : tr("Aún no tienes costes personales.")}
        </p>
      )}
      {me().role !== "viewer"
        ? button("new-cost", shared ? tr("Añadir coste compartido") : tr("Añadir coste personal"), "", scope)
        : ""}
    </>
  );
}
export async function costEditor(item: Cost | undefined | null, shared: boolean) {
  const tripId = currentTrip().id;
  if (!costCurrencies) costCurrencies = (await api<{ digits: Record<string, number> }>("/currencies.json")).digits;
  if (workspace.trip?.id !== tripId || !dialog.open) return;
  const codes = new Set(Object.keys(costCurrencies));
  if (item) codes.add(item.currency);
  const names =
    typeof Intl.DisplayNames === "function"
      ? new Intl.DisplayNames([TripI18n.locale()], { type: "currency" })
      : null;
  const options = [...codes].sort().map((code) => {
    const name = names?.of(code);
    return (
      <option key={code} value={code}>
        {name && code !== name ? code + " · " + name : code}
      </option>
    );
  });
  const bookings = currentTrip().bookings.map((b) => {
    const label = [longDate(b.date), hourOf(b), titleOf(b), b.travelers.map(nameOf).join(", ")]
      .filter(Boolean)
      .join(" · ");
    return (
      <option key={b.id} value={b.id}>
        {label}
      </option>
    );
  });
  modal(
    item ? tr("Editar coste") : tr("Nuevo coste"),
    <>
      {form(
        "cost",
        <>
          <input type="hidden" name="id" defaultValue={item?.id || crypto.randomUUID()} />
          <input type="hidden" name="version" defaultValue={item?.version || 0} />
          {control("name", tr("Concepto"), "text", item?.name || "", true, { maxLength: 160 })}
          {control(
            "day",
            tr("Fecha del coste"),
            "date",
            item?.day || workspace.planDay || currentTrip().date,
            true
          )}
          <label className="full">
            {tr("Movimiento")}
            <select name="movement" defaultValue={item?.amount.startsWith("-") ? "refund" : "cost"}>
              <option value="cost">{tr("Registrar gasto")}</option>
              <option value="refund">{tr("Registrar reembolso")}</option>
            </select>
          </label>
          {control(
            "amount",
            tr("Importe"),
            "text",
            item ? costAmountText(item.amount.replace(/^-/, "")) : "",
            true,
            { inputMode: "decimal", maxLength: 20 }
          )}
          <label>
            {tr("Moneda")}
            <select name="currency" defaultValue={item?.currency} required>
              <option value="">{tr("Elige una moneda")}</option>
              {options}
            </select>
          </label>
          <output className="full metadata" id="cost-preview"></output>
          <label className="full">
            {tr("Reserva vinculada")}
            <select name="booking" defaultValue={item?.booking}>
              <option value="">{tr("Sin vincular")}</option>
              {bookings}
            </select>
          </label>
          <label className="check full">
            <input type="checkbox" name="shared" defaultChecked={Boolean(shared)} />
            {tr("Compartir el coste con todo el grupo")}
          </label>
        </>,
        tr("Guardar coste")
      )}
      {button("costs", tr("Volver a los costes"), "text-btn", shared ? "shared" : "personal")}
      {item ? button("remove-cost", tr("Eliminar coste"), "text-btn", item.id) : ""}
    </>
  );
  const costForm = ensure(dialog.querySelector<Editor>("form"));
  const preview = ensure(costForm.querySelector<HTMLElement>("#cost-preview"));
  function showPreview() {
    const data = costForm.elements;
    const code = data.currency.value;
    const digits =
      code === item?.currency && costCurrencies[code] == null
        ? (item.amount.split(".")[1]?.length ?? 0)
        : costCurrencies[code];
    const match = /^(-?)([0-9]{1,14})(?:[.,]([0-9]{1,4}))?$/.exec(data.amount.value.trim());
    const fraction = match?.[3] || "";
    if (!match || digits == null || /[1-9]/.test(fraction.slice(digits))) {
      preview.textContent = "";
      return;
    }
    const negative = match[1] === "-" || data.movement.value === "refund";
    const whole = BigInt(match[2]);
    const format = new Intl.NumberFormat(TripI18n.locale(), {
      style: "currency",
      currency: code,
      currencyDisplay: "code",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    const decimals = fraction.padEnd(digits, "0").slice(0, digits);
    const amount = format
      .formatToParts(negative ? (whole === 0n ? -0 : -whole) : whole)
      .map((part) => (part.type === "fraction" ? decimals : part.value))
      .join("");
    preview.textContent = tr("Se guardará {amount}", { amount });
  }
  costForm.addEventListener("input", showPreview);
  costForm.addEventListener("change", showPreview);
  showPreview();
}
export async function saveCost(data: Fields, shared: boolean) {
  await api(route("/costs/" + data.id), {
    name: data.name,
    day: data.day,
    booking: data.booking,
    currency: data.currency,
    amount: data.movement === "refund" ? "-" + data.amount.trim().replace(/^-/, "") : data.amount,
    shared,
    version: Number(data.version),
  });
  await refresh();
  costList(shared ? "shared" : "personal");
}
