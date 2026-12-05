"use strict";

let costCurrencies;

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
      <span class="cost-amount">${esc(item.amount.replace(".", ","))} ${
      esc(item.currency)
    }</span>${
      item.owner === trip.me && me().role !== "viewer"
        ? button("edit-cost", "Editar coste", "text-btn", item.id)
        : ""
    }</li>`;
  }).join("");
  const totalRows = totals.map(([currency, amount]) =>
    `<div><dt>${esc(currency)}</dt><dd>${
      esc(amount.replace(".", ","))
    }</dd></div>`
  ).join("");
  modal(
    "Costes del viaje",
    '<div class="toggle">' +
      button("costs", "Personales", shared ? "" : "active", "personal") +
      button("costs", "Compartidos", shared ? "active" : "", "shared") +
      "</div>" +
      (rows
        ? '<h3>Total por moneda</h3><dl class="cost-totals">' + totalRows +
          '</dl><ul class="cost-list">' + rows + "</ul>"
        : `<p class="empty">${
          shared
            ? "Aún no hay costes compartidos."
            : "Aún no tienes costes personales."
        }</p>`) +
      (me().role !== "viewer"
        ? button(
          "new-cost",
          shared ? "Añadir coste compartido" : "Añadir coste personal",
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
      b.date,
      hourOf(b),
      titleOf(b),
      b.travelers.map(nameOf).join(", "),
    ].filter(Boolean).join(" · ");
    return `<option value="${esc(b.id)}" ${
      item?.booking === b.id ? "selected" : ""
    }>${esc(label)}</option>`;
  }).join("");
  modal(
    item ? "Editar coste" : "Nuevo coste",
    form(
      "cost",
      `<input type="hidden" name="id" value="${
        esc(item?.id || crypto.randomUUID())
      }">
    <input type="hidden" name="version" value="${item?.version || 0}">` +
        control(
          "name",
          "Concepto",
          "text",
          item?.name || "",
          true,
          'maxlength="160"',
        ) +
        control(
          "day",
          "Fecha del coste",
          "date",
          item?.day || planDay || trip.date,
          true,
        ) +
        control(
          "amount",
          "Importe (negativo para un reembolso)",
          "text",
          item?.amount.replace(".", ",") || "",
          true,
          'inputmode="decimal" maxlength="20"',
        ) +
        '<label>Moneda<select name="currency" required><option value="">Elige una moneda</option>' +
        options + "</select></label>" +
        '<label class="full">Reserva vinculada<select name="booking"><option value="">Sin vincular</option>' +
        bookings + "</select></label>" +
        `<label class="check full"><input type="checkbox" name="shared" ${
          shared ? "checked" : ""
        }>Compartir el coste con todo el grupo</label>`,
      "Guardar coste",
    ) +
      button(
        "costs",
        "Volver a los costes",
        "text-btn",
        shared ? "shared" : "personal",
      ) +
      (item
        ? button("remove-cost", "Eliminar coste", "text-btn", item.id)
        : ""),
  );
}

async function saveCost(data, shared) {
  await api(route("/costs/" + data.id), {
    name: data.name,
    day: data.day,
    booking: data.booking,
    currency: data.currency,
    amount: data.amount,
    shared,
    version: Number(data.version),
  });
  await refresh();
  costList(shared ? "shared" : "personal");
}
