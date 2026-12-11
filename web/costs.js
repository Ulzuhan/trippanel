"use strict";

let costCurrencies;

// Los importes llegan con punto decimal; en español se muestran con coma.
const costAmountText = (amount) => (TripI18n.lang === "en" ? amount : amount.replace(".", ","));


function costList(scope) {
  const shared = scope === "shared";
  const entries = trip.costs.entries.filter((item) => item.shared === shared);
  const totals = Object.entries(trip.costs.totals[scope]);
  const bookings = new Map(trip.bookings.map((b) => [b.id, b]));
  const rows = entries.map((item) => {
    const booking = bookings.get(item.booking);
    const detail = [
      longDate(item.day),
      shared && nameOf(item.owner),
      booking && titleOf(booking),
    ].filter(Boolean).join(" · ");
    return `<li><div><strong>${esc(item.name)}</strong><small>${
      esc(detail)
    }</small></div>
      <span class="cost-amount">${esc(costAmountText(item.amount))} ${
      esc(item.currency)
    }</span>${
      item.owner === trip.me && me().role !== "viewer"
        ? button("edit-cost", tr("Editar coste"), "text-btn", item.id)
        : ""
    }</li>`;
  }).join("");
  const totalRows = totals.map(([currency, amount]) =>
    `<div><dt>${esc(currency)}</dt><dd>${
      esc(costAmountText(amount))
    }</dd></div>`
  ).join("");
  modal(
    tr("Costes del viaje"),
    '<div class="toggle">' +
      button("costs", tr("Solo tú"), shared ? "" : "active", "personal", { pressed: !shared }) +
      button("costs", tr("Grupo"), shared ? "active" : "", "shared", { pressed: shared }) +
      "</div>" +
      (rows
        ? "<h3>" + tr("Total por moneda") + '</h3><dl class="cost-totals">' + totalRows +
          '</dl><ul class="cost-list">' + rows + "</ul>"
        : `<p class="empty">${
          shared
            ? tr("Aún no hay costes compartidos.")
            : tr("Aún no tienes costes personales.")
        }</p>`) +
      (me().role !== "viewer"
        ? button(
          "new-cost",
          shared ? tr("Añadir coste compartido") : tr("Añadir coste personal"),
          "",
          scope,
        )
        : ""),
  );
}

async function costEditor(item, shared) {
  const tripId = trip.id;
  if (!costCurrencies) costCurrencies = (await api("/currencies.json")).digits;
  if (trip?.id !== tripId || !dialog.open) return;
  const codes = new Set(Object.keys(costCurrencies));
  if (item) codes.add(item.currency);
  const names = typeof Intl.DisplayNames === "function"
    ? new Intl.DisplayNames([TripI18n.locale()], { type: "currency" })
    : null;
  const options = [...codes].sort().map((code) => {
    const name = names?.of(code);
    return `<option value="${esc(code)}" ${
      item?.currency === code ? "selected" : ""
    }>${esc(name && code !== name ? code + " · " + name : code)}</option>`;
  }).join("");
  const bookings = trip.bookings.map((b) => {
    const label = [
      longDate(b.date),
      hourOf(b),
      titleOf(b),
      b.travelers.map(nameOf).join(", "),
    ].filter(Boolean).join(" · ");
    return `<option value="${esc(b.id)}" ${
      item?.booking === b.id ? "selected" : ""
    }>${esc(label)}</option>`;
  }).join("");
  modal(
    item ? tr("Editar coste") : tr("Nuevo coste"),
    form(
      "cost",
      `<input type="hidden" name="id" value="${
        esc(item?.id || crypto.randomUUID())
      }">
    <input type="hidden" name="version" value="${item?.version || 0}">` +
        control(
          "name",
          tr("Concepto"),
          "text",
          item?.name || "",
          true,
          'maxlength="160"',
        ) +
        control(
          "day",
          tr("Fecha del coste"),
          "date",
          item?.day || planDay || trip.date,
          true,
        ) +
        `<label class="full">${tr("Movimiento")}<select name="movement">
          <option value="cost">${tr("Registrar gasto")}</option>
          <option value="refund" ${item?.amount.startsWith("-") ? "selected" : ""}>${tr("Registrar reembolso")}</option>
        </select></label>` +
        control(
          "amount",
          tr("Importe"),
          "text",
          item ? costAmountText(item.amount.replace(/^-/, "")) : "",
          true,
          'inputmode="decimal" maxlength="20"',
        ) +
        "<label>" + tr("Moneda") + '<select name="currency" required><option value="">' + tr("Elige una moneda") + "</option>" +
        options + '</select></label>' +
        '<output class="full metadata" id="cost-preview"></output>' +
        '<label class="full">' + tr("Reserva vinculada") + '<select name="booking"><option value="">' + tr("Sin vincular") + "</option>" +
        bookings + "</select></label>" +
        `<label class="check full"><input type="checkbox" name="shared" ${
          shared ? "checked" : ""
        }>${tr("Compartir el coste con todo el grupo")}</label>`,
      tr("Guardar coste"),
    ) +
      button(
        "costs",
        tr("Volver a los costes"),
        "text-btn",
        shared ? "shared" : "personal",
      ) +
      (item
        ? button("remove-cost", tr("Eliminar coste"), "text-btn", item.id)
        : ""),
  );
  const costForm = dialog.querySelector("form");
  const preview = costForm.querySelector("#cost-preview");
  function showPreview() {
    const data = costForm.elements;
    const code = data.currency.value;
    const digits = code === item?.currency && costCurrencies[code] == null
      ? item.amount.split(".")[1]?.length ?? 0 : costCurrencies[code];
    const match = /^(-?)([0-9]{1,14})(?:[.,]([0-9]{1,4}))?$/.exec(data.amount.value.trim());
    const fraction = match?.[3] || "";
    if (!match || digits == null || /[1-9]/.test(fraction.slice(digits))) {
      preview.textContent = "";
      return;
    }
    const negative = match[1] === "-" || data.movement.value === "refund";
    const whole = BigInt(match[2]);
    const format = new Intl.NumberFormat(TripI18n.locale(), {
      style: "currency", currency: code, currencyDisplay: "code",
      minimumFractionDigits: digits, maximumFractionDigits: digits,
    });
    const decimals = fraction.padEnd(digits, "0").slice(0, digits);
    const amount = format.formatToParts(negative ? (whole === 0n ? -0 : -whole) : whole)
      .map(part => part.type === "fraction" ? decimals : part.value).join("");
    preview.textContent = tr("Se guardará {amount}", { amount });
  }
  costForm.addEventListener("input", showPreview);
  costForm.addEventListener("change", showPreview);
  showPreview();
}

async function saveCost(data, shared) {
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
