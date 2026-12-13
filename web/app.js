"use strict";

// Tras un retorno de versión, una pestaña puede ejecutar este archivo con la portada de una
// versión anterior, que no carga i18n.js (tests/account_rollback_browser.cjs). Entonces
// todo queda en español, con las mismas funciones que daría i18n.js.
if (typeof TripI18n !== "object") {
  const fill = (text, values) =>
    values
      ? text.replace(/\{(\w+)\}/g, (mark, key) => (Object.hasOwn(values, key) ? String(values[key]) : mark))
      : text;
  const plural = (count, one, many, values) => fill(count === 1 ? one : many, { n: count, ...values });
  Object.assign(globalThis, {
    TripI18n: { lang: "es", tr: fill, trn: plural, locale: (spanish = "es") => spanish },
    tr: fill,
    trn: plural,
  });
}

const app = document.querySelector("#app");
const dialog = document.querySelector("#dialog");
const toolsBar = document.querySelector("#tools");
const tripsUrl = "/?vista=mis-viajes";
const types = {
  flight: tr("Vuelo"),
  ferry: tr("Ferry"),
  cruise: tr("Crucero"),
  train: tr("Tren"),
  car: tr("Coche de alquiler"),
  stay: tr("Estancia"),
  transfer: tr("Traslado"),
  ...TripAtlas.visits,
};
const sources = {
  assistant: tr("Asistente"),
  pdf: tr("PDF"),
  paste: tr("Texto o enlace"),
  ics: tr("Calendario ICS"),
  csv: tr("Archivo CSV"),
  image: tr("Captura"),
  manual: tr("Formulario"),
  copy: tr("Plan del viaje duplicado"),
  email: tr("Correo"),
};
const boardingPoints = {
  flight: [["departureTerminal", tr("Terminal de salida")], ["arrivalTerminal", tr("Terminal de llegada")]],
  ferry: [["departurePier", tr("Muelle de salida")], ["arrivalPier", tr("Muelle de llegada")]],
};
const passengerGuideLink = '<a class="button" href="/guia-filipinas" hreflang="es" target="_blank" rel="noopener noreferrer">' +
  (TripI18n.lang === "en" ? tr("Visados y derechos en Filipinas (guía en español)") : tr("Visados y derechos en Filipinas")) + '</a>';
const roles = {
  reviewer: tr("Revisión"),
  contributor: tr("Aportación"),
  viewer: tr("Lectura"),
};
const invitationRoles = {
  viewer: tr("Puede consultar el viaje"),
  contributor: tr("Puede añadir reservas y proponer cambios"),
  reviewer: tr("Puede añadir reservas y aprobar cambios"),
};
const labels = {
  proposal: tr("Para revisar"),
  conflict: tr("Discrepancia"),
  offer: tr("Oferta opcional"),
  duplicate: tr("Billete reenviado"),
};
const mailStates = {
  ...labels,
  closed: tr("Cerrada"),
  review: tr("Por revisar"),
  ambiguous: tr("Reserva por identificar"),
  automatic: tr("Aplicado por regla"),
  applied: tr("Cambio aprobado"),
  booked: tr("Reserva guardada"),
  "price-alert": tr("Alerta personal de precio"),
  "seat-alert": tr("Alerta personal de asiento"),
  discarded: tr("Descartado"),
  cancelled: tr("Cancelada en TripPanel"),
};
// Los nombres en español identifican la pestaña (estado y dirección); esto es solo lo que se ve.
const tabLabels = { Hoy: tr("Hoy"), Viaje: tr("Viaje"), Cambios: tr("Cambios") };
// Textos fijos que el servidor guarda con cada cambio: se traducen al mostrarlos.
// Los asuntos, remitentes y cuerpos de correos reales se muestran tal cual.
const systemSubjects = {
  "Cancelación en TripPanel": tr("Cancelación en TripPanel"),
  "Corrección de reserva": tr("Corrección de reserva"),
  "Propuesta de horario": tr("Propuesta de horario"),
  "Propuesta de horario sin conexión": tr("Propuesta de horario sin conexión"),
  "Propuesta anterior sustituida": tr("Propuesta anterior sustituida"),
  "Reprogramación por revisar": tr("Reprogramación por revisar"),
  "Aviso de horario revisado": tr("Aviso de horario revisado"),
  "Reprogramación recibida": tr("Reprogramación recibida"),
  "Copia del billete recibida": tr("Copia del billete recibida"),
  "Oferta de cambio recibida": tr("Oferta de cambio recibida"),
  "Horario por contrastar": tr("Horario por contrastar"),
};
const subjectText = (subject) => (Object.hasOwn(systemSubjects, subject) ? systemSubjects[subject] : subject);
const sourceText = (source) => String(source ?? "")
  .replace(/^Correo(?= · |$)/, () => tr("Correo"))
  .replace(/^Remitente desconocido(?= · )/, () => tr("Remitente desconocido"))
  .replace(/ · verificado$/, () => " · " + tr("verificado"))
  .replace(/ · sin verificar$/, () => " · " + tr("sin verificar"));
const mailTimes = "Horas que figuran en el correo: ";
const bodyText = (body) =>
  body === "La fuente no indica una hora inequívoca." ? tr("La fuente no indica una hora inequívoca.")
  : typeof body === "string" && body.startsWith(mailTimes)
  ? tr("Horas que figuran en el correo: {times}", { times: body.slice(mailTimes.length) })
  : body;

let trips = [], trip = null, tab = "Hoy", mine = true, feedbackTimer;
let airportMode = false;
let accountMode = false, signedIn = false, accountUrl = "";
let viewSession = null;
const accountChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel("trippanel-account") : null;
let lastSync, syncFailed = false, loadGeneration = 0, renderedTools;
const compactHeader = matchMedia("(max-width: 600px)");
let dialogOrigin;
const reviewForms = new Map();

const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    }[char]),
  );
const route = (suffix) => `/api/trips/${trip.id}${suffix}`;
const me = () => trip.members.find((member) => member.id === trip.me);
const nameOf = (id) =>
  trip.members.find((member) => member.id === id)?.name ?? "";
const titleOf = (b) => b.location || `${b.from} → ${b.to}`;
const hourOf = (b) => b.depart || b.checkIn || "";
// El idioma se fija al cargar la página. La agenda y el buscador comparten los formatos.
const longDayFormat = new Intl.DateTimeFormat(TripI18n.locale(), {
  weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC",
});
const shortDayFormat = new Intl.DateTimeFormat(TripI18n.locale(), {
  weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const longDate = (day) => longDayFormat.format(new Date(`${day}T12:00:00Z`));
const shortDate = (day, year = false) => {
  const parts = Object.fromEntries(
    shortDayFormat.formatToParts(new Date(`${day}T12:00:00Z`)).map((p) => [p.type, p.value.replace(".", "")]),
  );
  return `${parts.weekday} ${parts.day} ${parts.month}${year ? " " + parts.year : ""}`;
};
const spanText = (minutes) =>
  minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")}`;
const minutesBetween = (from, to) =>
  Math.round((Date.parse(to + ":00Z") - Date.parse(from + ":00Z")) / 60000);
const zoneCity = (zone) =>
  zone.includes("/")
    ? tr("hora de {city}", { city: zone.split("/").pop().replaceAll("_", " ") })
    : tr("hora {zone}", { zone });
const clockSeconds = () => Math.floor(Date.now() / 60000) * 60;
const countdown = (from, to, instant, now) => {
  const minutes = instant === null ? minutesBetween(from, to) : (instant - now) / 60;
  if (minutes <= 0) return tr("Ahora");
  return minutes < 1440
    ? tr("En {time}", { time: spanText(minutes) })
    : tr("El {date}", { date: shortDate(to.slice(0, 10)) });
};
const button = (action, label, css = "", id = "", { name, pressed, description } = {}) =>
  `<button type="button" class="${css}" data-action="${action}" data-id="${
    esc(id)
  }"${name ? ' aria-label="' + esc(name) + '"' : ""}${description ? ' aria-describedby="' + esc(description) + '"' : ""}${pressed !== undefined ? ' aria-pressed="' + pressed + '"' : ""}>${esc(label)}</button>`;
const bookingActionName = (title, day) => tr("Ver reserva · {title} · {date}", { title, date: shortDate(day) });

async function api(path, data) {
  const sessionAtStart = viewSession;
  const options = data === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  };
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    if (error instanceof TypeError) throw new TypeError(tr("Sin respuesta de TripPanel. Comprueba la conexión y vuelve a intentarlo."));
    throw error;
  }
  const body = await response.json();
  if (sessionAtStart !== viewSession) throw new Error(tr("La sesión ha cambiado."));
  if (!response.ok) {
    if (response.status === 401 && accountMode && signedIn) forgetAccount();
    throw Object.assign(new Error(body.error || tr("No se pudo completar la operación.")), { status: response.status, review: body.review });
  }
  return body;
}
function forgetAccount() {
  ++loadGeneration;
  viewSession = null;
  trip = null;
  trips = [];
  reviewForms.clear();
  signedIn = false;
  resetPlanner();
  if (dialog.open) dialog.close();
  document.querySelector("#dialog-body").replaceChildren();
  document.querySelector("#feedback").textContent = "";
  document.title = "TripPanel";
  render();
}
function leaveAccount() {
  history.replaceState(null, "", "/");
  forgetAccount();
}
accountChannel?.addEventListener("message", ({ data }) => {
  if (viewSession && data?.logout === viewSession) leaveAccount();
});
async function enterAccount(create = false) {
  const invite = new URLSearchParams(location.hash.slice(1)).get("invite") ||
    "";
  const query = new URLSearchParams(location.search);
  const view = query.get("vista");
  const { url } = await api("/api/auth/login", {
    invite, create, trip: query.get("viaje") || "", view,
    changes: view === "cambios", // Both published 0.2 releases use this flag when returning from Account.
  });
  location.assign(url);
}
function feedback(message) {
  const box = document.querySelector("#feedback");
  box.textContent = message;
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => box.textContent = "", 5000);
}
function showError(error) {
  if (dialog.open) {
    const summary = dialog.querySelector(".error");
    summary.textContent = error.message;
    summary.focus();
  } else {
    feedback(error.message);
  }
}
function keepReviewForm() {
  const review = dialog.querySelector("form[data-review-key]");
  if (review) reviewForms.set(review.dataset.reviewKey, review);
}
function finishReviewForm(review) {
  if (!review?.dataset.reviewKey) return;
  reviewForms.delete(review.dataset.reviewKey);
  delete review.dataset.reviewKey;
}
function modal(title, content) {
  keepReviewForm();
  const opened = dialog.open;
  if (!opened && !dialogOrigin) dialogOrigin = document.activeElement;
  document.querySelector("#dialog-body").innerHTML = `<header><h2 id="dialog-title" tabindex="-1">${
    esc(title)
  }</h2>${
    button("close", tr("Cerrar"))
  }</header><div class="error" role="alert" tabindex="-1"></div>${content}`;
  if (opened) {
    dialog.scrollTop = 0;
    dialog.querySelector("h2").focus({ preventScroll: true });
  } else {
    dialog.showModal();
  }
}
function dialogStep(open, label, trigger) {
  if (!dialog.open) return open();
  const body = dialog.querySelector("#dialog-body");
  const previous = [...body.childNodes], position = dialog.scrollTop;
  open();
  const back = document.createElement("button");
  back.type = "button";
  back.className = "text-btn step-back";
  back.dataset.dialogBack = "";
  back.textContent = label;
  back.onclick = () => {
    keepReviewForm();
    body.replaceChildren(...previous);
    dialog.scrollTop = position;
    (trigger || body.querySelector("h2")).focus();
  };
  body.querySelector("header").after(back);
}
function control(
  name,
  label,
  type = "text",
  value = "",
  required = false,
  extra = "",
) {
  return `<label>${esc(label)}<input type="${type}" name="${name}" value="${
    esc(value)
  }" ${required ? "required" : ""} ${extra}></label>`;
}
function form(id, content, submit) {
  return `<form data-form="${id}"><div class="form-grid">${content}</div><div class="actions-end"><button class="primary">${
    esc(submit)
  }</button></div></form>`;
}
function tripUrl(id, view) {
  const query = new URLSearchParams({ viaje: id });
  if (view === "Hoy" && airportMode) query.set("vista", "aeropuerto");
  if (view === "Viaje" || view === "Cambios") query.set("vista", view.toLowerCase());
  return "/?" + query;
}
function restoreAgenda(state) {
  if (state?.trip !== trip.id) return;
  airportMode = tab === "Hoy" && state.airport === true;
  mine = state.mine !== false;
  planDay = typeof state.day === "string" ? state.day : "";
  planMode = ["bookings", "ideas", "planned", "checklist"].includes(state.mode) ? state.mode : "bookings";
}
async function loadTrip(id, newTab = "Hoy", state = null) {
  const generation = ++loadGeneration;
  const nextTrip = await api(`/api/trips/${id}?drafts=first`);
  if (generation !== loadGeneration) return;
  lastSync = new Date();
  syncFailed = false;
  if (trip?.id !== id) {
    airportMode = false;
    reviewForms.clear();
    resetPlanner();
    mine = true;
  }
  trip = nextTrip;
  const details = { id, title: trip.title, date: trip.date, timezone: trip.timezone, owner: trip.owner, role: me().role };
  const entry = trips.find((t) => t.id === id);
  if (entry) Object.assign(entry, details);
  else trips.unshift(details);
  tab = newTab;
  restoreAgenda(state);
  render();
}
async function refresh() {
  await loadTrip(trip.id, tab);
}

// Selector de idioma: la vista actual con ?lang=, que el servidor guarda en la cookie
// tp_lang. Está al pie (index.html) y, en la bienvenida, el otro idioma junto a las acciones.
function languageUrl(lang) {
  const url = new URL(location.href);
  url.searchParams.set("lang", lang);
  return url.pathname + url.search + url.hash;
}
function otherLanguage() {
  const [lang, name] = TripI18n.lang === "en" ? ["es", "Español"] : ["en", "English"];
  return `<a class="language" href="${esc(languageUrl(lang))}" hreflang="${lang}" lang="${lang}">${name}</a>`;
}
function welcome() {
  return `<section class="welcome"><div><h1>${tr("Un viaje, un solo plan.")}</h1>
    <p>${tr("Reúne las reservas del grupo y consulta tu próxima salida, el billete y los cambios que te afectan.")}</p>
    <div class="actions">${button("new-trip", tr("Crear viaje"), "primary")}${
      button("demo", tr("Abrir viaje de ejemplo"))
    }</div><p class="language-switch">${otherLanguage()}</p></div>
    <div class="sample"><p class="kicker">${tr("Así lo ve Alex en el viaje de ejemplo")}</p>
    <div class="ticket"><p class="countdown">${tr("Llegas en 1 h 45")}</p><span class="time">11:50</span><h2>${tr("Muelle de Cebú")}</h2><small>${tr("Ferry desde Tagbilaran")}</small></div>
    <div class="notice alert"><strong>${tr("El vuelo a Coron se adelanta a las 13:00")}</strong><p>${tr("Tu margen en Cebú baja de 3 h 05 a 25 min.")}</p></div></div></section>`;
}
function myTrips() {
  return `<section class="panel my-trips"><div class="section-head"><h1>${tr("Mis viajes")}</h1><div class="actions">${
    button("new-trip", tr("Crear viaje"), "primary") + (trips.length ? button("flight-history", tr("Mis vuelos")) : "")
  }</div></div>${trips.length ? `<ul class="my-trip-list">${trips.map(t => {
    const metadata = [
      t.date && tr("Inicio del viaje · {date}", { date: shortDate(t.date, true) }),
      t.timezone && zoneCity(t.timezone),
      t.owner ? tr("Organizador") : roles[t.role],
    ].filter(Boolean);
    return `<li><a href="${esc(tripUrl(t.id, "Hoy"))}">${esc(t.title)}</a>${
      metadata.length ? `<p class="metadata">${esc(metadata.join(" · "))}</p>` : ""
    }</li>`;
  }).join("")}</ul>` : `<p class="empty">${tr("Todavía no tienes viajes.")}</p>
  ${button("demo", tr("Abrir viaje de ejemplo"))}`}</section>`;
}
function inPort(b, day, visibleIds) {
  return b.portCall && !b.portCall.overlap && visibleIds?.has(b.portCall.next) &&
    (b.arriveDate || b.date) < day && day < b.portCall.date;
}
function inProgress(b, day, visibleIds) {
  return Boolean(day && b.date < day && ((b.kind === "stay" && day <= b.checkOutDate) ||
    ((TripAtlas.visits[b.kind] || b.kind === "car" || b.kind === "cruise") && day < b.arriveDate) ||
    inPort(b, day, visibleIds)));
}
function agenda(bookings, selectedDay = "", shape = null) {
  const visibleIds = new Set(bookings.map(b => b.id));
  const schedule = bookings.filter((b) =>
    !selectedDay || b.date === selectedDay || b.arriveDate === selectedDay || b.bagDropDate === selectedDay ||
    inProgress(b, selectedDay, visibleIds)
  );
  const isArrival = (b) =>
    Boolean(
      selectedDay && b.arriveDate === selectedDay && b.date !== selectedDay,
    );
  const cutoff = (b) => Boolean(selectedDay && b.bagDropDate === selectedDay && b.date !== selectedDay);
  const ongoing = (b) => inProgress(b, selectedDay, visibleIds);
  const dayOf = (b) =>
    ongoing(b) || cutoff(b) ? selectedDay : isArrival(b) ? b.arriveDate : b.date;
  const timeOf = (b) => cutoff(b) ? b.bagDropCloses : ongoing(b) ? "" : isArrival(b) ? b.arrive : hourOf(b);
  if (!schedule.length) {
    return `<p class="empty">${tr("Aún no hay reservas en esta vista.")}</p>`;
  }
  const sorted = schedule.sort((a, b) =>
    dayOf(a).localeCompare(dayOf(b)) ||
    (timeOf(a) || "99").localeCompare(timeOf(b) || "99")
  );
  const rows = sorted.map((b) => {
    const point = boardingPoints[b.kind]?.[isArrival(b) ? 1 : 0];
    const before = [
      cutoff(b) ? tr("Cierre de equipaje") : isArrival(b)
        ? TripAtlas.timeLabels(b.kind).arrive
        : (ongoing(b) && b.checkOutDate === selectedDay
          ? tr("Salida del alojamiento")
          : b.kind === "car" && !ongoing(b) ? tr("Recogida del coche") : types[b.kind]),
      b.kind === "stay" && !ongoing(b) && !b.checkIn && tr("Hora pendiente"),
      b.kind === "stay" && b.checkOutDate && tr("Hasta el {date}", { date: shortDate(b.checkOutDate) }),
      cutoff(b) && tr("Salida el {date} a las {time}.", { date: shortDate(b.date), time: b.depart }),
      !cutoff(b) && !isArrival(b) && b.bagDropDate &&
        tr("Cierre de equipaje el {date} a las {time}.", { date: shortDate(b.bagDropDate), time: b.bagDropCloses }),
      b.flightNumber || b.trainNumber || b.ship,
      b.kind === "cruise" && ongoing(b) && (inPort(b, selectedDay, visibleIds) ? tr("En puerto") : tr("Día de navegación")),
      legLabel(b),
      b.platform && tr("Andén {platform}", { platform: b.platform }),
      point && b[point[0]] && point[1] + " " + b[point[0]],
    ];
    const arriveVerb = b.kind === "car" ? tr("Devolución") : TripAtlas.visits[b.kind] ? tr("Termina") : tr("Llega");
    const arriveNote = !cutoff(b) && b.arrive && !inPort(b, selectedDay, visibleIds) &&
      (b.arriveDate && b.arriveDate !== b.date
        ? tr("{verb} {date} a las {time}", { verb: arriveVerb, date: shortDate(b.arriveDate), time: b.arrive })
        : tr("{verb} a las {time}", { verb: arriveVerb, time: b.arrive }));
    return {
      b, day: dayOf(b), time: timeOf(b), arrival: isArrival(b), ongoing: ongoing(b),
      title: inPort(b, selectedDay, visibleIds) ? tr("Escala en {place}", { place: b.to }) : titleOf(b),
      before: before.filter(Boolean), arriveNote, travelers: b.travelers.map(nameOf).join(", "),
    };
  });
  if (shape) return shape(rows);
  let last = "";
  return rows.map((r) => {
    const day = last !== r.day ? `<p class="days">${esc(longDate(r.day))}</p>` : "";
    last = r.day;
    return `${day}<div class="row"><time>${
      esc(r.time || "—")
    }</time><div class="row-body"><h3>${esc(r.title)}</h3><small>${
      esc([...r.before, r.arriveNote, r.travelers].filter(Boolean).join(" · "))
    }</small></div>${button("detail", tr("Ver"), "text-btn", r.b.id, { name: bookingActionName(r.title, r.day) })}</div>`;
  }).join("");
}
function dayRail(rows, day, stamp) {
  // Una línea por hora del día: gruesa mientras se viaja, punteada mientras se espera.
  const isToday = stamp.slice(0, 10) === day, now = stamp.slice(11);
  const timed = [], untimed = [], moving = new Set();
  for (const r of rows) {
    const { b } = r;
    if (!r.time) {
      untimed.push({ type: "booking", r, b });
      continue;
    }
    const arrivesToday = !r.arrival && b.kind !== "stay" && b.arrive && b.arrive !== r.time &&
      (b.arriveDate || b.date) === day;
    timed.push({ type: "booking", rank: 3, time: r.time, r, b, opens: arrivesToday, closes: r.arrival });
    if (r.arrival) moving.add(b.id);
    if (!r.arrival && !b.bagDropDate && b.date === day && b.bagDropCloses && b.bagDropCloses !== r.time) {
      timed.push({ type: "event", rank: 2, time: b.bagDropCloses, b, title: tr("Cierre de equipaje"), place: b.from });
    }
    if (arrivesToday) {
      timed.push({
        type: "event", rank: 1, time: b.arrive, b, closes: true,
        title: TripAtlas.timeLabels(b.kind).arrive, place: b.to || b.location,
      });
    }
  }
  if (isToday && timed.length) timed.push({ type: "now", rank: 0, time: now });
  timed.sort((a, b) => a.time.localeCompare(b.time) || a.rank - b.rank);
  for (const c of trip.connections.filter((item) => item.day === day)) {
    const index = timed.findIndex((item) => item.b?.id === c.departing);
    if (index >= 0) timed.splice(index, 0, { type: "gap", c });
  }
  const last = timed.length - 1;
  const lines = timed.map((item, index) => {
    if (item.closes) moving.delete(item.b.id);
    if (item.opens) moving.add(item.b.id);
    const css = [
      index === last ? "end" : moving.size ? "move" : "wait",
      isToday && item.time && item.type !== "now" && item.time < now ? "past" : "",
    ].join(" ");
    const mark = '<i aria-hidden="true"></i>';
    if (item.type === "now") {
      return `<div class="rail-item now ${css}"><time data-now>${esc(item.time)}</time>${mark}<div class="row-body"><strong>${tr("Ahora")}</strong></div></div>`;
    }
    if (item.type === "gap") {
      return `<div class="rail-item gap ${css}"><span></span>${mark}<div class="row-body rail-gap">${connectionGap(item.c)}</div></div>`;
    }
    if (item.type === "event") {
      return `<div class="rail-item minor ${css}"><time>${esc(item.time)}</time>${mark}<div class="row-body"><strong>${esc(item.title)}</strong><small>${esc(item.place || "")}</small></div></div>`;
    }
    const { r } = item;
    return `<div class="row rail-item ${css}"><time>${esc(r.time)}</time>${mark}<div class="row-body"><h3>${esc(r.title)}</h3><small>${
      esc([...r.before, item.opens || r.arrival ? "" : r.arriveNote, r.travelers].filter(Boolean).join(" · "))
    }</small></div>${button("detail", tr("Ver"), "text-btn", r.b.id, { name: bookingActionName(r.title, r.day) })}</div>`;
  });
  const loose = untimed.map(({ r }) =>
    `<div class="row"><time>—</time><div class="row-body"><h3>${esc(r.title)}</h3><small>${
      esc([...r.before, r.arriveNote, r.travelers].filter(Boolean).join(" · "))
    }</small></div>${button("detail", tr("Ver"), "text-btn", r.b.id, { name: bookingActionName(r.title, r.day) })}</div>`
  );
  return `<p class="days">${esc(longDate(day))}</p>${
    lines.length ? `<div class="rail">${lines.join("")}</div>` : ""
  }${loose.join("")}`;
}
function localStamp() {
  // The replay advances on its own clock so the same trip can be tried on any date.
  let current;
  if (trip.demo) {
    current = trip.demoClock;
  } else {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-GB", {
        timeZone: trip.timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts().map((p) => [p.type, p.value]),
    );
    current =
      `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
  }
  return current;
}
function upcoming(mineBookings, current, now) {
  const events = [];
  for (const b of mineBookings) {
    for (
      const [key, label] of [
        ["depart", TripAtlas.timeLabels(b.kind).depart],
        ["bagDropCloses", tr("Cierre de equipaje")],
        ["arrive", TripAtlas.timeLabels(b.kind).arrive],
        ["checkIn", tr("Entrada")],
      ]
    ) {
      if (!b[key]) continue;
      const day = key === "arrive" ? b.arriveDate || b.date : key === "bagDropCloses" ? b.bagDropDate || b.date : b.date;
      const stamp = `${day}T${b[key]}`;
      // El reloj de la demo y las respuestas de versiones anteriores usan la hora civil.
      const instant = trip.demo ? undefined : trip.bookingInstants?.[b.id]?.[key];
      if (instant === null || (instant === undefined ? stamp < current : instant < now)) continue;
      const slot = b.location ? "location" : key === "arrive" ? "to" : "from";
      events.push({ b, key, label, day, slot, when: b[key], stamp, instant: instant ?? null });
    }
  }
  return events.sort((a, b) => a.instant !== null && b.instant !== null
    ? a.instant - b.instant : a.stamp.localeCompare(b.stamp));
}
function peopleCard() {
  return `<section class="panel"><h2>${tr("Grupo de viaje")}</h2><div class="group">${
    trip.members.map((p) =>
      `<span title="${esc(p.name)}" class="initial">${
        esc(p.name[0].toUpperCase())
      }</span>`
    ).join("")
  }</div><p class="metadata tall">${
    esc(trip.members.map((p) => p.name).join(", "))
  }</p>${
    `<details class="options"><summary>${tr("Permisos del grupo")}</summary>
      <ul>${trip.members.map(p => `<li><strong>${esc(p.name)}</strong> · ${invitationRoles[p.role]}</li>`).join("")}</ul>
      <p class="metadata">${tr("Los billetes personales solo están disponibles para quien los aporta y los viajeros autorizados.")}</p></details>` +
    (trip.owner ? button("invite", tr("Invitar a una persona")) : "")
  }</section>`;
}
function todayStatus(stamp) {
  const sync = lastSync.toLocaleString(TripI18n.locale(), {
    timeZone: trip.timezone, day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const clock = trip.demo ? tr("Reloj del ejemplo") : tr("Hora local");
  const offline = !navigator.onLine || syncFailed ? tr("Sin conexión") + " · " : "";
  return `${clock} ${stamp.slice(11)} · ${offline}${tr("Última sincronización {time}", { time: sync })}`;
}
function todayNotices(bookings) {
  const personal = new Map(bookings.map(b => [b.id, b]));
  const noticed = new Set(trip.notices);
  const groups = new Map();
  for (const change of trip.changes) {
    const booking = personal.get(change.booking);
    if (!booking || change.status !== "applied" || !noticed.has(change.id)) continue;
    const group = groups.get(booking.id) || { change, fields: new Map() };
    for (const field of changeFields(change, booking, true)) {
      if (!group.fields.has(field.key) && (booking[field.key] || "") === (change.patch[field.key] || "")) {
        group.fields.set(field.key, field);
      }
    }
    if (group.fields.size) groups.set(booking.id, group);
  }
  if (!groups.size) return "";
  return `<section class="panel"><h2>${tr("Cambios que te afectan")}</h2>${
    [...groups].slice(0, 3).map(([id, { change, fields }]) => {
      const b = personal.get(id);
      return `<div class="today-change"><h3>${esc(titleOf(b))}</h3><ul>${
        [...fields.values()].map(f => `<li>${esc(f.label)} ${esc(f.before)} → ${esc(f.after)}</li>`).join("")
      }</ul><p class="metadata">${esc(changeReach(change, b, true, false))}</p></div>`;
    }).join("")
  }${button("tab", tr("Revisar historial"), "text-btn", "Cambios")}</section>`;
}
// Las vistas rápidas abren el documento autorizado en el visor del dispositivo.
// La ficha mantiene la descarga explícita y el acceso a la gestión de documentos.
function boardingDocuments(b) {
  const docs = b.private?.documents || [];
  const original = b.private?.attachment ? [{ id: b.id, previous: Boolean(b.ticketChanged || b.revision) }] : [];
  // Misma prioridad que en la copia. Los permisos describen acceso, no titularidad.
  const rank = doc => doc.id === b.id ? 2 : !doc.travelers ? 1 : doc.travelers.length ? 3 : 0;
  return [...original, ...docs].sort((a, b) => Number(a.previous) - Number(b.previous) || rank(a) - rank(b));
}
function documentAudience(doc) {
  if (!doc.name) return "";
  if (!doc.travelers) return tr("Compartido contigo");
  if (doc.travelers.length > 2) return tr("Lo veis tú y {n} personas más", { n: doc.travelers.length });
  return doc.travelers.length ? tr("Lo veis tú y {people}", { people: listText(doc.travelers.map(nameOf)) }) : tr("Solo tú");
}
function boardingLinks(b, prominent = false) {
  return boardingDocuments(b).map((doc, index) => {
    const label = doc.id === b.id ? (doc.previous ? tr("Abrir billete anterior") : tr("Abrir billete")) :
      doc.previous ? tr("Anterior al cambio · {name}", { name: doc.name }) : doc.name;
    const visibility = documentAudience(doc);
    const description = [label, visibility, titleOf(b), shortDate(b.date, true)].filter(Boolean).join(" · ");
    return `<a class="button${prominent && index === 0 && !doc.previous ? " primary" : ""}" data-boarding
      href="${esc(route("/documents/" + encodeURIComponent(doc.id) + "?open=1"))}"
      target="_blank" rel="noopener noreferrer" aria-label="${esc(description)}">${esc(label)}${visibility ? " · " + esc(visibility) : ""}</a>`;
  }).join("");
}
function boardingTravelers(b) {
  const first = b.travelers.includes(trip.me) ? trip.me : b.travelers[0];
  const names = b.travelers.length > 3 ? tr("{name} y {n} personas más", { name: nameOf(first), n: b.travelers.length - 1 }) :
    listText(b.travelers.map(nameOf));
  return esc(tr("Viajeros del tramo · {names}", { names }));
}
function boardingInfo(b, arrival) {
  const point = boardingPoints[b.kind]?.[arrival ? 1 : 0];
  const info = [b.flightNumber || b.trainNumber || b.ship, point && b[point[0]] && [point[1], b[point[0]]].join(" · "),
    b.platform && tr("Andén {platform}", { platform: b.platform })].filter(Boolean);
  return info.length ? `<p class="boarding-info">${esc(info.join(" · "))}</p>` : "";
}
function clockLine(stamp) {
  return `<p class="metadata today-clock" data-today-clock="${esc(stamp)}">${esc(todayStatus(stamp))}</p>`;
}
function airportView(events, stamp, now) {
  const copy = lastCopy();
  const next = events.find(event => ["flight", "ferry", "train", "cruise"].includes(event.b.kind)) || events[0];
  const others = trip.bookings.filter(b => b.id !== next?.b.id && (b.private?.attachment || b.private?.documents?.length))
    .sort((a, b) => {
      const past = item => (item.arriveDate || item.checkOutDate || item.date) < stamp.slice(0, 10);
      const order = a.date.localeCompare(b.date) || hourOf(a).localeCompare(hourOf(b));
      return Number(past(a)) - Number(past(b)) || (past(a) ? -order : order);
    });
  return `<section class="airport stack"><div class="section-head"><h1>${tr("Modo aeropuerto")}</h1>
      ${button("airport", tr("Volver a Hoy"))}</div>
    ${todayTicket(next, stamp, now)}${clockLine(stamp)}
    ${copy?.stale ? offlineCard(copy) : ""}
    ${others.length ? `<section class="panel"><h2>${tr("Otros billetes")}</h2>
      ${others.map(b => `<div class="boarding-row"><strong>${esc(titleOf(b))}</strong>
        <small>${esc([shortDate(b.date, true), hourOf(b), b.flightNumber || b.trainNumber].filter(Boolean).join(" · "))}</small>
        <small>${boardingTravelers(b)}</small>
        <div class="actions">${boardingLinks(b)}</div></div>`).join("")}</section>` : ""}
    ${copy?.stale ? "" : offlineCard(copy)}</section>`;
}
function todayTicket(next, stamp, now) {
  if (!trip.bookings.length && me().role !== "viewer" && !trip.planned?.length) {
    return `<section class="panel stack"><h2>${tr("Tu primera reserva")}</h2>
      <p>${tr("Usa el correo, PDF o imagen de tu reserva. Revisa el horario y elige quién viaja antes de guardar.")}</p>
      <div class="actions">${button("booking-import", tr("Importar mi primera reserva"), "primary")}
      ${button("add", tr("Añadir reserva"))}</div></section>`;
  }
  if (!next) return `<div class="panel"><h2>${tr("Sin tramos próximos")}</h2><p class="empty">${tr("Consulta el itinerario completo en Viaje.")}</p></div>`;
  const b = next.b;
  const stop = TripAtlas.bookingStops([b], trip.places).find(point => point.slot === next.slot);
  const labels = TripAtlas.timeLabels(b.kind);
  const times = [
    ["bagDropCloses", tr("Cierre de equipaje"), b.bagDropDate || b.date],
    ["depart", labels.depart, b.date],
    ["arrive", labels.arrive, b.arriveDate || b.date],
  ].filter(([key]) => key !== next.key && b[key]);
  const ticket = boardingLinks(b, true);
  return `<article class="ticket today-ticket"><div class="ticket-heading"><p class="kicker">${esc(
    [shortDate(next.day), zoneCity(trip.timezone)].join(" · "),
  )}</p><p class="countdown" data-countdown="${esc(next.stamp)}" data-instant="${next.instant ?? ""}">${esc(
    countdown(stamp, next.stamp, next.instant, now),
  )}</p></div><div class="ticket-milestone"><p>${esc(next.label)}</p>
  <time class="time" datetime="${esc(next.stamp)}">${esc(next.when)}</time></div><h2>${esc(titleOf(b))}</h2>${boardingInfo(b, next.key === "arrive")}${
    times.length ? `<dl class="ticket-times">${times.map(([key, label, day]) =>
      `<div><dt>${esc(label)}</dt><dd><time datetime="${esc(day + "T" + b[key])}">${esc(
        day === next.day ? b[key] : tr("{date} a las {time}", { date: shortDate(day), time: b[key] }),
      )}</time></dd></div>`
    ).join("")}</dl>` : ""
  }${ticket ? `<p class="boarding-info">${boardingTravelers(b)}</p>` : ""}
  <div class="actions">${ticket}${button("detail", tr("Ver reserva"), ticket ? "text-btn" : "primary", b.id)}${stop && !airportMode ? directions(stop) : ""}</div></article>`;
}
function today() {
  const personal = trip.bookings.filter((b) => b.travelers.includes(trip.me));
  const stamp = localStamp();
  const now = clockSeconds();
  const events = upcoming(personal, stamp, now);
  if (airportMode) return airportView(events, stamp, now);
  const next = events[0];
  const day = stamp.slice(0, 10);
  const upcomingIds = new Set(events.map(event => event.b.id));
  const relevant = personal.filter(b => {
    const end = b.checkOutDate || b.arriveDate || b.date;
    return upcomingIds.has(b.id) || end > day || (end === day && (!hourOf(b) || b.kind === "stay"));
  });
  const assigned = new Set(relevant.map(b => b.id));
  const notice = todayNotices(relevant);
  const waiting = trip.changes.filter((c) =>
    c.kind === "proposal" && c.status === "pending" && assigned.has(c.booking)
  );
  const review = waiting.length
    ? `<section class="notice alert"><strong>${
      trn(waiting.length, "1 cambio por revisar", "{n} cambios por revisar")
    }</strong>${
      waiting.slice(0, 3).map((c) => {
        const b = trip.bookings.find((b) => b.id === c.booking);
        return `<p>${esc(titleOf(b))}: ${changeDiff(c, b)}</p>${b && c.base === b.revision ? marginLines(c, b) : ""}`;
      }).join("")
    }${button("tab", tr("Ver cambios por revisar"), "text-btn", "Cambios")}</section>`
    : "";
  const quick = trip.bookings.some(b => b.private?.attachment || b.private?.documents?.length ||
    (b.travelers.includes(trip.me) && ["flight", "ferry", "train", "cruise"].includes(b.kind)))
    ? button("airport", tr("Modo aeropuerto"), "airport-button") : "";
  const copy = lastCopy();
  if (!trip.bookings.length && !trip.planned?.length && me().role !== "viewer" && !copy) {
    return `<div class="layout"><div class="stack">${todayTicket(next, stamp, now)}${clockLine(stamp)}</div>${peopleCard()}</div>`;
  }
  return `<div class="layout"><div class="stack">${todayTicket(next, stamp, now)}${review}
  ${copy?.stale ? offlineCard(copy) : ""}<section class="panel"><div class="section-head"><h2>${tr("Mi itinerario")}</h2>${
    '<div class="actions">' + button("directory", tr("Reservas y billetes"), "text-btn") +
      quick + "</div>"
  }</div>${agenda(personal, day, (rows) => dayRail(rows, day, stamp))}</section>${notice}${clockLine(stamp)}</div>
    <aside class="stack">${copy?.stale ? "" : offlineCard(copy)}${peopleCard()}</aside></div>`;
}
const listText = (items) => new Intl.ListFormat(TripI18n.locale(), { type: "conjunction" }).format(items);
function changeFields(c, booking, localDates = false) {
  const fieldLabels = { date: tr("Fecha"), checkIn: tr("Entrada"), checkOutDate: tr("Salida del alojamiento"),
    flightNumber: tr("Vuelo"), bagDropCloses: tr("Cierre de equipaje"), bagDropDate: tr("Fecha del cierre de equipaje"),
    ...TripAtlas.timeLabels(booking?.kind) };
  if (c.patch.cancelled) return [{ key: "cancelled", label: tr("Estado"), before: tr("Activa"), after: tr("Cancelada") }];
  if (booking && c.id.startsWith("review-")) Object.assign(fieldLabels, Object.fromEntries(ReservationReview.fields(booking)));
  const show = (value) => localDates && /^\d{4}-\d\d-\d\d$/.test(value) ? shortDate(value, true) : value || "—";
  return Object.keys(c.patch).filter(k => (c.previous[k] ?? "") !== (c.patch[k] ?? "")).map((k) => {
    const display = (fields) => k === "bagDropDate" && !fields[k] && fields.bagDropCloses ? tr("Día de salida")
      : k === "checkIn" && !fields[k] ? tr("Hora pendiente") : show(fields[k]);
    return { key: k, label: fieldLabels[k] || "", before: display(c.previous), after: display(c.patch) };
  });
}
function changeDiff(c, booking) {
  return changeFields(c, booking).map((f) =>
    `${f.label ? f.label + " " : ""}${esc(f.before)} → ${esc(f.after)}`
  ).join(" · ");
}
// Cada fila se lee de corrido («Salida 15:40 → 23:30»): las columnas se alinean con anchos fijos.
function changeTable(c, booking, heads, done) {
  const fields = changeFields(c, booking);
  if (!fields.length) return "";
  const tight = (value) => /^\d\d:\d\d$/.test(value) ? " tight" : "";
  return `<div class="diff${done ? " done" : ""}" role="table" aria-label="${tr("Qué cambia")}"><div class="diff-head" role="row"><span class="k" role="cell"></span> <span class="v" role="columnheader">${
    heads[0]
  }</span> <i aria-hidden="true"></i> <span class="v" role="columnheader">${heads[1]}</span></div>${
    fields.map((f) =>
      `<div role="row"><span class="k" role="rowheader">${esc(f.label)}</span> <span class="v was${tight(f.before)}" role="cell">${
        esc(f.before)
      }</span> <i aria-hidden="true">→</i> <span class="v now${tight(f.after)}" role="cell">${esc(f.after)}</span></div>`
    ).join("")
  }</div>`;
}
function changeReach(c, booking, applied, open) {
  if (!booking || c.kind === "duplicate") return "";
  const group = booking.travelers.length > 1 && booking.travelers.length === trip.members.length;
  const who = group ? tr("todo el grupo") : listText(booking.travelers.map(nameOf));
  if (!Object.keys(c.patch).length || (!open && !applied)) return tr("Reserva de {who}.", { who });
  let text = applied ? tr("Cambió para {who}.", { who }) : tr("Cambia para {who}.", { who });
  const byHour = "depart" in c.patch;
  if (open && (byHour || "date" in c.patch) && booking.depart) {
    const others = [...new Set(
      trip.bookings.filter((b) =>
        b.id !== booking.id && b.kind === booking.kind && b.from === booking.from &&
        b.to === booking.to && b.date === booking.date && b.depart === booking.depart
      ).flatMap((b) => b.travelers).filter((id) => !booking.travelers.includes(id)),
    )].map(nameOf);
    if (others.length) {
      const values = { people: listText(others), time: booking.depart, date: shortDate(booking.date) };
      text += " " + (others.length > 1
        ? (byHour ? tr("{people} siguen en la salida de las {time} con otra reserva.", values)
          : tr("{people} siguen en la salida del {date} con otra reserva.", values))
        : (byHour ? tr("{people} sigue en la salida de las {time} con otra reserva.", values)
          : tr("{people} sigue en la salida del {date} con otra reserva.", values)));
    }
  }
  return text;
}
// La diferencia en UTC también cubre cierres la noche anterior y cambios de reloj.
function changeMargins(c, booking) {
  const after = { ...booking, ...c.patch };
  return (trip.connections || []).flatMap((link) => {
    const leaves = link.departing === booking.id;
    if (!leaves && link.arriving !== booking.id) return [];
    const departing = trip.bookings.find((b) => b.id === link.departing);
    const place = departing.from;
    if (c.patch.cancelled) {
      return [{ worse: true, text: tr("Si retiras este tramo, revisa la conexión en {place}.", { place }) }];
    }
    const points = leaves ? ["from", "departureTerminal", "departurePier"] : ["to", "arrivalTerminal", "arrivalPier"];
    if (points.some(key => key in c.patch)) {
      return [{ text: tr("Cambia el punto de conexión en {place}. Vuelve a estimar el traslado.", { place }) }];
    }
    if ("date" in c.patch || "arriveDate" in c.patch) {
      return [{ text: tr("Cambia de día: tu conexión en {place} se recalcula al aprobar.", { place }) }];
    }
    const milestone = b => leaves ? (b.bagDropCloses ? "bagDropCloses" : "depart") : "arrive";
    const was = trip.bookingInstants?.[booking.id]?.[milestone(booking)];
    const now = trip.proposalInstants?.[c.id]?.[milestone(after)];
    if (was == null || was === now) return [];
    if (now == null) return [{ text: tr("Falta una hora para calcular el margen en {place}. Confírmala con el operador.", { place }) }];
    const gross = link.gross + (leaves ? now - was : was - now) / 60;
    if (gross > 1440) return [];
    if (gross < 0) {
      const values = { place, time: spanText(-gross) };
      return [{ worse: true, text: (leaves ? after : departing).bagDropCloses
        ? tr("Llegarías {time} después del cierre de equipaje en {place}. Consulta alternativas.", values)
        : tr("Llegarías {time} después de la salida en {place}. Consulta alternativas.", values) }];
    }
    const risk = gross === 0 || (link.maximum != null && gross <= link.maximum);
    const next = gross === 0 ? tr("Sin margen para el traslado. Consulta alternativas.")
      : link.maximum == null ? tr("Falta descontar el traslado. Comprueba la ruta.")
      : gross < link.minimum ? tr("El traslado requiere al menos {minutes} min. Consulta alternativas.", { minutes: link.minimum })
      : risk ? tr("El traslado puede tardar hasta {minutes} min. Revisa la ruta.", { minutes: link.maximum })
      : tr("Tras el traslado quedarían al menos {time} según la estimación.", { time: spanText(gross - link.maximum) });
    const margin = { place, from: spanText(link.gross), to: spanText(gross) };
    const delta = link.gross < 0 ? tr("Con este cambio tendrías {time} en {place} antes de descontar el traslado.", { place, time: spanText(gross) })
      : gross < link.gross ? tr("Tu margen en {place} baja de {from} a {to}.", margin)
      : tr("Tu margen en {place} sube de {from} a {to}.", margin);
    return [{
      worse: risk || gross < link.gross,
      text: delta + " " + next,
    }];
  });
}
const marginLines = (c, booking) =>
  changeMargins(c, booking).map((m) => `<p class="impact${m.worse ? " worse" : ""}">${esc(m.text)}</p>`).join("");
function changeCard(c, allowApproval = true, contextual = false) {
  const booking = trip.bookings.find((b) => b.id === c.booking) || trip.cancelled?.find(b => b.id === c.booking);
  const closed = c.status === "declined" || c.status === "closed";
  const applied = c.status === "applied";
  const stale = booking && c.base !== booking.revision && !applied;
  const open = booking && c.kind === "proposal" && c.status === "pending" && !stale;
  const canApprove = allowApproval && open && me().role === "reviewer";
  const conflict = allowApproval && c.kind === "conflict" && c.status === "recorded" && booking && !stale && !booking.cancelled;
  const heads = applied ? [tr("Antes"), tr("Ahora")] : [stale ? tr("Al proponerlo") : tr("Vigente"), tr("Propuesto")];
  // En la ficha de la reserva el cambio va en una línea: la ficha ya enseña los valores
  // vigentes y los viajeros.
  const line = allowApproval ? "" : changeDiff(c, booking);
  const table = allowApproval ? changeTable(c, booking, heads, applied) : line && `<p class="diff">${line}</p>`;
  const reach = allowApproval ? changeReach(c, booking, applied, open) : "";
  const stamp = receivedStamp(c.received);
  const service = allowApproval && (open || conflict)
    ? [legLabel(booking), booking.flightNumber || booking.trainNumber || booking.ship, shortDate(booking.date, true),
      hourOf(booking) || tr("Hora pendiente")].filter(Boolean).join(" · ") : "";
  const next = conflict ? tr("Contrasta el aviso con el billete antes de corregir la reserva.")
    : allowApproval && open && !canApprove ? tr("Pendiente de aprobación por una persona con permiso de revisión.")
    : canApprove && c.patch.cancelled ? tr("Solo se retirará de TripPanel. El proveedor conservará la reserva.") : "";
  return `<article class="change${open ? " pending" : ""}"><div class="card-top"><span class="pill ${
    closed ? "gray" : applied ? "" : c.kind === "duplicate" ? "gray" : c.kind === "offer" ? "line"
      : c.kind === "conflict" || stale ? "red" : "amber"
  }">${
    esc(
      c.status === "declined" ? tr("Rechazada") : closed ? tr("Cerrada") : applied
        ? c.patch.cancelled ? tr("Cancelada en TripPanel") : tr("Confirmado")
        : stale && c.kind === "proposal"
        ? tr("Requiere nueva revisión")
        : labels[c.kind],
    )
  }</span><small>${esc(stamp)}</small></div>
    <h3>${esc(contextual && booking ? titleOf(booking) : subjectText(c.subject))}</h3><small>${
    esc(contextual && booking ? subjectText(c.subject) : booking ? titleOf(booking) : tr("Reserva por identificar"))
  }${service ? " · " + esc(service) : ""} · ${esc(sourceText(c.source))}</small>
    ${table}${reach ? `<p class="reach">${esc(reach)}</p>` : ""}${
    open ? marginLines(c, booking) : ""
  }${next ? `<p class="reach">${esc(next)}</p>` : ""}
  <details><summary>${tr("Ver fuente")}</summary><p>${esc(bodyText(c.body))}</p>${
    c.receipt ? button("mail-receipt", tr("Abrir mi correo original"), "", c.receipt) : ""
  }</details>
    ${conflict ? button("detail", tr("Ver reserva"), "", booking.id, { name: bookingActionName(titleOf(booking), booking.date) }) +
      (me().role === "reviewer" ? button("resolve-conflict", tr("Cerrar sin cambiar la reserva"), "text-btn", c.id) : "") : ""}
    ${c.status === "closed" && c.actor
      ? `<small>${esc(tr("Revisada por {name}. La reserva se mantuvo.", { name: nameOf(c.actor) }))}</small>` : ""}
    ${
    applied
      ? `<small>${c.automatic
        ? tr("Aplicado por la regla de {name}", { name: esc(nameOf(c.actor)) })
        : tr("Aprobado por {name}", { name: esc(nameOf(c.actor)) })
      }${trip.notices.includes(c.id) ? " · " + tr("Aviso para ti") : ""}</small>`
      : ""
  }
    ${
    canApprove ? (c.patch.cancelled ? button("review-cancellation", tr("Revisar cancelación"), "primary", c.id)
      : button("approve", tr("Aprobar cambio"), "primary", c.id)) : ""
  }${canApprove
      ? button("decline", tr("Rechazar propuesta"), "text-btn", c.id) : ""
  }</article>`;
}
async function reviewSchedule(patch) {
  const source = dialog.querySelector("form"), tripId = trip.id;
  const review = await api(route("/proposals/review"), { patch });
  if (trip?.id !== tripId || !dialog.open || !source?.isConnected) return;
  if (review.proposal) {
    const status = review.status === "applied" ? tr("Esta propuesta ya está aprobada.")
      : review.status === "closed" ? tr("Propuesta cerrada.") : tr("Esta propuesta ya está pendiente de aprobación.");
    modal(tr("Revisar horario"), "<p>" + status + "</p>");
    return;
  }
  const labels = TripSchedule.labels(review.kind);
  const show = value => esc(TripSchedule.describe(value));
  const current = Object.entries(review.schedule).map(([key, value]) =>
    `<dt>${esc(labels[key])}</dt><dd>${show(value)}</dd>`).join("");
  const details = `<h3>${esc([review.service, review.title].filter(Boolean).join(" · "))}</h3>
    <h4>${tr("Horario vigente")}</h4><dl>${current}</dl><p>${tr("Motivo")} · ${esc(review.reason)}</p>` +
    (review.staleProposal ? "<p>" + tr("Una propuesta anterior de este archivo quedó desactualizada.") + "</p>" : "");
  const rows = review.changes.map(c => `<fieldset class="full"><legend>${esc(labels[c.field])}</legend>
    <p>${tr("En la copia original")} · ${show(c.original)}</p><p>${tr("En el viaje")} · ${show(c.current)}</p>
    <p>${tr("Propuesto en el archivo")} · ${show(c.edited)}</p>${c.conflict
      ? `<label>${tr("Elegir valor de {field}", { field: esc(labels[c.field]) })}<select name="${esc(c.field)}" required><option value="">${tr("Elige qué conservar")}</option>
        <option value="trip">${tr("Mantener el del viaje")}</option><option value="file">${tr("Proponer el del archivo")}</option></select></label>` : ""}</fieldset>`).join("");
  modal(tr("Revisar horario"), details + (rows ? form("schedule-submit", rows +
    "<p>" + tr("Los horarios y avisos se actualizarán cuando se apruebe la propuesta.") + "</p>", tr("Guardar propuesta revisada"))
    : "<p>" + tr("El viaje ya contiene el horario del archivo.") + "</p>"));
  const editor = dialog.querySelector("form");
  if (editor) editor.scheduleReview = { patch, version: review.version };
}
function pendingRows(entries) {
  return entries.map((d) => {
    const received = new Date(d.created * 1000).toLocaleString(TripI18n.locale(), {
      timeZone: trip.timezone, dateStyle: "medium", timeStyle: "short",
    });
    const pasted = ["paste", "csv", "ics"].includes(d.ext);
    return `<div class="row"><span>${esc(d.label || sources[d.ext] || d.ext.toUpperCase())} · ${
      esc(received)
    }</span>${button(pasted ? "review-paste" : "review-import", tr("Revisar"), "", d.id)}</div>`;
  }).join("");
}
function reviewQueue() {
  const proposals = trip.changes.filter(c => c.kind === "proposal" && c.status === "pending");
  const revisions = new Map(trip.bookings.map(b => [b.id, b.revision]));
  const conflicts = trip.changes.filter(c => c.kind === "conflict" && c.status === "recorded"
    && c.booking && revisions.get(c.booking) === c.base);
  const mail = trip.pendingMail || [];
  const total = proposals.length + conflicts.length + mail.length + (trip.imports || []).length;
  return { proposals, conflicts, mail, total, more: trip.moreMail || trip.moreImports };
}
function changes({ proposals, conflicts, mail, total }) {
  const drafts = pendingRows(trip.imports || []);
  const messages = mail.map((r, index) => {
    const stamp = receivedStamp(r.received);
    return `<div class="row"><div class="row-body">${esc(mailStates[r.state])}<small>${esc(stamp)}</small></div>${
      button("mail-receipt", tr("Revisar correo"), "", r.id,
        { name: tr("Revisar correo {n} · {date}", { n: index + 1, date: stamp }) })
    }</div>`;
  }).join("");
  const applied = new Map();
  for (const change of trip.changes) {
    if (change.status !== "applied") continue;
    const group = applied.get(change.booking) || [];
    group.push(change);
    applied.set(change.booking, group);
  }
  const active = new Set(conflicts);
  const notices = trip.changes.filter(c => c.status !== "pending" && c.status !== "applied" && !active.has(c));
  const card = c => changeCard(c, true, true);
  const group = (title, content) => content ? `<section class="change-group"><h3>${title}</h3>${content}</section>` : "";
  const previous = Array.from(applied.values(), items => card(items[0]) + (items.length === 1 ? ""
    : `<details class="past-changes"><summary>${tr("Ver cambios anteriores de esta reserva")}</summary>${items.slice(1).map(card).join("")}</details>`)).join("");
  const writable = me().role !== "viewer";
  return `<div class="layout"><section class="panel"><div class="section-head"><h2>${
    total ? tr("Pendientes del viaje") : tr("Historial de cambios")
  }</h2></div>
    ${group(tr("Cambios por revisar"), proposals.map(card).join(""))}
    ${group(tr("Discrepancias por contrastar"), conflicts.map(card).join(""))}
    ${group(tr("Correos privados por identificar"), messages + (trip.moreMail ? button("mail", tr("Ver todos mis correos")) : ""))}
    ${
    drafts
      ? group(tr("Importaciones por revisar"), drafts + (trip.moreImports ? button("pending-page", tr("Ver más borradores"), "", "2") : ""))
      : ""
  }
    ${total && (previous || notices.length) ? `<h2 class="tall">${tr("Historial de cambios")}</h2>` : ""}
    ${group(tr("Cambios confirmados"), previous)}
    ${group(tr("Avisos, ofertas y discrepancias"), notices.map(card).join(""))}
    ${!trip.changes.length && !total ? '<p class="empty">' + tr("Aquí aparecerán las propuestas y los cambios de tus reservas.") + "</p>" : ""}
  </section><aside class="stack">
    ${writable ? '<section class="panel stack"><h2>' + tr("Archivos del viaje") + "</h2>" + button("booking-import", tr("Importar reservas")) +
      button("import-schedule", tr("Aplicar horario de una copia sin conexión"), "text-btn") + "</section>" : ""}
    ${
    writable
      ? `<section class="panel"><h2>${tr("Correo del viaje")}</h2><p class="tall">${trip.channels?.forwarding === false
        ? tr("Importa un archivo EML para revisar el correo. El reenvío directo no está configurado.")
        : tr("Revisa los billetes y cambios que has recibido.")}</p>${
        button("mail", trip.channels?.forwarding === false && !trip.channels.imap
          ? tr("Importar correo EML") : tr("Abrir bandeja"))
      }</section>`
      : ""
  }
    ${
    trip.demo && trip.owner
      ? `<section class="panel subtle"><h2>${tr("Buzón de ejemplo")}</h2><p class="tall">${
        trip.nextMessage
          ? tr("Incorpora los mensajes del viaje de Filipinas en orden de llegada.")
          : tr("Los cuatro mensajes ya están en el historial.")
      }</p>${
        trip.nextMessage
          ? button(
            "replay",
            tr("Recibir siguiente mensaje"),
            "primary",
            trip.nextMessage,
          )
          : ""
      }</section>`
      : ""
  }
    </aside></div>`;
}
function tripTools(list) {
  const select = trips.length
    ? `<select id="trip-select" aria-label="${tr("Mis viajes")}"><option value="">${tr("Mis viajes")}</option>${
      trips.map((t) => `<option value="${esc(t.id)}" ${trip?.id === t.id ? "selected" : ""}>${esc(t.title)}</option>`).join("")
    }</select>`
    : "";
  let actions = trip ? button("new-trip", tr("Crear viaje")) : "";
  if (trips.length && !trip && !list) actions += button("flight-history", tr("Mis vuelos"));
  if (!accountMode || signedIn) actions += button(trip ? "assistant" : "assistants", tr("Asistentes"));
  if (accountMode) {
    actions += signedIn
      ? (accountUrl ? `<a class="button" href="${esc(accountUrl)}" rel="noreferrer">${tr("Mi cuenta")}</a>` : "") +
        button("logout", tr("Cerrar sesión"))
      : button("login", tr("Entrar con Account"));
  }
  if (trips.length && compactHeader.matches) {
    return select + `<details class="trip-menu"><summary id="trip-menu-trigger">${tr("Menú")}</summary>
      <div class="trip-menu-items">${actions}</div></details>`;
  }
  return select + actions;
}
function render() {
  const previousLocations = app.querySelector(".map-unlocated");
  if (previousLocations && previousLocations.dataset.trip === trip?.id) {
    mapLocationsOpen = previousLocations.open;
  }
  if (!trip || tab !== "Viaje" || (narrowMap.matches && !mapOpen)) {
    streetMode = false;
    TripStreets.close();
  }
  const list = (!accountMode || signedIn) && new URLSearchParams(location.search).get("vista") === "mis-viajes";
  const tools = tripTools(list);
  const brand = document.querySelector(".brand");
  const home = trip || list || trips.length;
  brand.href = home ? tripsUrl : "/";
  brand.setAttribute("aria-label", home ? tr("TripPanel, mis viajes") : tr("TripPanel, inicio"));
  if (renderedTools !== tools) {
    toolsBar.innerHTML = tools;
    renderedTools = tools;
  }
  // Con la sesión de Account abierta, las otras herramientas de KaiCorp Labs entran sin volver a pedirla.
  for (const link of document.querySelectorAll("#kc-app-switcher .kc-switcher-list a:not([aria-current])")) {
    const url = new URL(link.href);
    url.search = accountMode && signedIn ? "?sso=1" : "";
    link.href = url.href;
  }
  if (!trip) {
    document.title = list ? tr("Mis viajes") + " · TripPanel" : "TripPanel · " + tr("Agenda de viaje");
    app.innerHTML = list ? myTrips() : welcome();
    if (
      accountMode && !signedIn &&
      new URLSearchParams(location.hash.slice(1)).has("invite")
    ) {
      app.querySelector(".welcome .actions").insertAdjacentHTML(
        "beforebegin",
        "<p>" + tr("Tienes una invitación al viaje. Entra con tu cuenta para canjearla.") + "</p>",
      );
    }
    return;
  }
  document.title = `${trip.title} · TripPanel`;
  // El aviso va fuera del botón: las pruebas buscan la pestaña por su nombre exacto.
  const queue = reviewQueue();
  const waiting = queue.more ? queue.total + "+" : queue.total;
  const waitingText = queue.more ? tr("Al menos {n} elementos por revisar", { n: queue.total })
    : queue.total === queue.proposals.length ? trn(waiting, "1 cambio por revisar", "{n} cambios por revisar")
    : trn(waiting, "1 elemento por revisar", "{n} elementos por revisar");
  if (tab !== "Hoy") airportMode = false;
  const url = tripUrl(trip.id, tab);
  const view = tab === "Hoy" ? today() : tab === "Viaje" ? journey() : changes(queue);
  const state = { trip: trip.id, mode: planMode, day: planDay, mine, airport: airportMode };
  if (airportMode && history.state?.fromToday) state.fromToday = true;
  if (location.pathname + location.search + location.hash !== url || JSON.stringify(history.state) !== JSON.stringify(state)) {
    history.replaceState(state, "", url);
  }
  if (airportMode) {
    app.innerHTML = view;
    return;
  }
  app.innerHTML = `<div class="intro"><div><h1>${
    esc(trip.title)
  }</h1><div class="meta">${
    trip.demo ? '<span class="pill gray">' + tr("Viaje de ejemplo") + "</span>" : ""
  }<span>${
    esc(tab === "Hoy" ? shortDate(localStamp().slice(0, 10), true)
      : tr("Inicio del viaje · {date}", { date: shortDate(trip.date, true) }))
  }</span><span title="${esc(trip.timezone)}">${esc(zoneCity(trip.timezone))}</span></div></div>
    <div class="actions">${
    me().role !== "viewer" && (tab !== "Hoy" || trip.bookings.length || trip.planned?.length)
      ? button("add", tr("Añadir reserva"), "primary") : ""
  }${trip.owner ? button("share", tr("Compartir")) + button("trip-settings", tr("Ajustes")) : ""}</div></div>
    <nav class="tabs" aria-label="${tr("Vistas del viaje")}">${
    ["Hoy", "Viaje", "Cambios"].map((name) =>
      `<button type="button" data-action="tab" data-id="${name}" ${
        name === tab ? 'class="active" aria-current="page"' : ""
      }${name === "Cambios" && waiting ? ' aria-describedby="waiting-summary"' : ""}>${tabLabels[name]}${
        name === "Cambios" && waiting ? `<span class="count" aria-hidden="true">${waiting}</span>` : ""
      }</button>`
    ).join("")
  }${waiting ? `<span id="waiting-summary" hidden>${esc(waitingText)}</span>` : ""}</nav>${view}`;
  if (tab === "Viaje") void drawMap();
}
function ticketLink(b, css = "button") {
  if (!b.private?.attachment) return "";
  const ext = b.private.attachment.split(".").at(-1).toUpperCase();
  const label = b.ticketChanged || b.revision
    ? (b.kind === "car" ? tr("Descargar bono anterior al cambio") : tr("Descargar billete anterior al cambio"))
    : (b.kind === "car" ? tr("Descargar bono {ext}", { ext }) : tr("Descargar billete {ext}", { ext }));

  return `<a class="${css}" href="${esc(route("/documents/" + encodeURIComponent(b.id)))}">${esc(label)}</a>`;
}
function reservationLink(url, label = tr("Abrir enlace de la reserva")) {
  if (!/^https?:\/\//i.test(url || "")) return "";
  return `<a class="button" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
}
// The server sends private.links in this order and leaves out the source link for anyone but its contributor.
function bookingLinks(b) {
  const labels = {
    checkin: tr("Hacer el check-in"),
    directions: tr("Cómo llegar"),
    source: tr("Consultar fuente original (solo tú)"),
  };
  return reservationLink(b.private?.url) +
    (b.private?.links || []).map(link => labels[link.kind] ? reservationLink(link.url, labels[link.kind]) : "").join("");
}
// The extra links travel as one list, the same one the assistants send.
const EXTRA_LINKS = [["checkinUrl", "checkin"], ["directionsUrl", "directions"]];
function extraLinkFields(leg = false) {
  return `<details class="full"><summary>${tr("Más enlaces")}</summary><div class="form-grid">${
    control("checkinUrl", leg ? tr("Enlace de check-in del tramo") : tr("Enlace de check-in"), "url", "", false, 'maxlength="2048"')
  }${
    control("directionsUrl", leg ? tr("Enlace de cómo llegar del tramo") : tr("Enlace de cómo llegar"), "url", "", false, 'maxlength="2048"')
  }<p class="muted full">${
    tr("Los enlaces a tu correo o a tu cuenta (Gmail, Outlook, TripIt…) se guardan como fuente original y solo los verás tú.")
  }</p></div></details>`;
}
function collectLinks(fields) {
  const links = EXTRA_LINKS.filter(([name]) => fields[name]?.trim())
    .map(([name, kind]) => ({ kind, url: fields[name].trim() }));
  for (const [name] of EXTRA_LINKS) delete fields[name];
  if (links.length) fields.links = links;
  return fields;
}
function detail(id, fromDirectory = false) {
  const b = trip.bookings.find((b) => b.id === id);
  if (!b) return ReservationReview.archive(id);
  const schedule = [
    [tr("Fecha"), shortDate(b.date, true) + " · " + zoneCity(trip.timezone)],
    [TripAtlas.timeLabels(b.kind).depart, b.kind !== "stay" && (b.depart || tr("Hora pendiente"))],
    [TripAtlas.timeLabels(b.kind).arrive, b.arrive],
    [TripAtlas.timeLabels(b.kind).arriveDate, b.arriveDate && shortDate(b.arriveDate, true)],
    [tr("Cierre de equipaje"), b.bagDropDate ? shortDate(b.bagDropDate, true) + " · " + b.bagDropCloses : b.bagDropCloses],
    [tr("Entrada"), b.kind === "stay" && (b.checkIn || tr("Hora pendiente"))],
    [tr("Salida del alojamiento"), b.checkOutDate && shortDate(b.checkOutDate, true)],
    [tr("Vuelo"), b.flightNumber],
    [tr("Barco"), b.ship],
    [tr("Camarote"), b.private?.cabin],
    [tr("Número de tren"), b.trainNumber],
    [tr("Andén de salida"), b.platform],
    ...(boardingPoints[b.kind] || []).map(([key, label]) => [label, b[key]]),
    [tr("Equipaje incluido"), b.private?.baggageAllowance],
    [tr("Coche y asiento"), b.private?.seat],
    [tr("Oficina de recogida"), b.kind === "car" && b.from],
    [tr("Oficina de devolución"), b.kind === "car" && b.to],
    [tr("Instrucciones de recogida"), b.private?.pickupInstructions],
    [tr("Instrucciones de devolución"), b.private?.returnInstructions],
    [tr("Dirección o punto de encuentro"), b.private?.address],
    [tr("Plazas reservadas"), b.private?.partySize],
    [tr("Localizador"), b.private?.locator],
    [tr("Localizador común"), b.private?.groupLocator],
  ];
  const metadata = [
    [tr("Tipo"), types[b.kind]],
    [tr("Viajeros"), b.travelers.map(nameOf).join(", ")],
    [tr("Aportado por"), nameOf(b.contributor)],
    [tr("Fuente"), sources[b.source]],
    [tr("Proveedor"), b.provider],
    [tr("Nota privada"), b.private?.note],
  ];
  const list = fields => '<dl>' + fields.filter(([, v]) => v)
    .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("") + "</dl>";
  const history = trip.changes.filter(change => change.booking === id);
  const bookingActions = ticketLink(b, "button primary") + additionalTicketLinks(b) + bookingLinks(b) +
    (b.travelers.includes(trip.me) ? button("wallet", tr("Mi cartera"), "", id) : "");
  modal(
    titleOf(b),
    `${bookingActions ? '<div class="actions booking-actions">' + bookingActions + '</div>' : ""}${list(schedule)}
    ${documentActions(b)}${connectionCards(id)}${TripTerminalMaps.render(b, trip.places?.[id])}
    ${b.kind === "flight" ? TripFlightStatus.render(b.trackingNumber, b.date, b.trackingDate, me().role !== "viewer", b.travelers.includes(trip.me)) : ""}
    <div class="actions">
    ${b.kind === "flight" ? passengerGuideLink : ""}
    ${b.canPropose ? button("propose", tr("Corregir o cancelar"), "", id) : ""}${
      b.kind === "flight" && b.private && me().role === "reviewer"
        ? button("mail-rule", tr("Regla de correo"), "", id)
        : ""
    }</div>${list(metadata)}${["paste", "csv", "ics"].includes(b.source) && b.private && (!b.multiLeg || (b.multiLeg.position === 1 && b.contributor === trip.me)) ? button("pasted-source", tr("Ver aportación original"), "", id) : ""}${relatedLegs(b, fromDirectory)}${history.length ? '<section class="tall"><h3>' + tr("Historial de esta reserva") + "</h3>" +
      history.map(change => changeCard(change, false)).join("") + "</section>" : ""}`,
  );
}
function walletFields(id, version, kind) {
  return '<input type="hidden" name="id" value="' + esc(id) + '"><input type="hidden" name="version" value="' +
    version + '"><input type="hidden" name="kind" value="' + kind + '">';
}

function boardingDetails(data) {
  if (data.state === "voided") return "<p>" + tr("Este pase está anulado. Comprueba tu reserva con la aerolínea.") + "</p>";
  if (data.state !== "available") return "<p>" + tr("Este archivo no contiene datos de vuelo estructurados. Puedes abrir el pase original en tu cartera.") + "</p>";
  const f = data.fields;
  const format = new Intl.DateTimeFormat(TripI18n.locale(), { timeZone: data.timezone, day: "numeric", month: "short",
    year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset" });
  const local = value => value && format.format(new Date(value));
  const minutes = data.departureChangeMinutes;
  const rows = [
    [tr("Vuelo del pase"), f.flightCode], [tr("Aeropuerto de salida"), f.departureAirportCode], [tr("Aeropuerto de llegada"), f.destinationAirportCode],
    [tr("Estado indicado"), f.transitStatus], [tr("Motivo"), f.transitStatusReason],
    [tr("Terminal de salida"), f.departureTerminal], [tr("Puerta de salida"), f.departureGate],
    [tr("Embarque previsto"), local(f.originalBoardingDate)], [tr("Embarque actualizado"), local(f.currentBoardingDate)],
    [tr("Salida prevista"), local(f.originalDepartureDate)], [tr("Salida actualizada"), local(f.currentDepartureDate)],
    [tr("Variación de la salida"), Number.isFinite(minutes) ? (minutes > 0 ? "+" : "") + minutes + " min" : ""],
    [tr("Llegada prevista"), local(f.originalArrivalDate)], [tr("Llegada actualizada"), local(f.currentArrivalDate)],
    [tr("Terminal de llegada"), f.destinationTerminal], [tr("Puerta de llegada"), f.destinationGate],
  ].filter(([, value]) => value);
  const match = { different: tr("El vuelo, la fecha o los aeropuertos difieren de tu reserva. Comprueba el pase antes de usarlo."),
    unknown: tr("Comprueba que el pase corresponde al tramo. Faltan datos para cotejar el vuelo y el día."),
    reservationAndDeparture: tr("La referencia de la reserva y la hora de salida coinciden con tu pase."),
    routeAndDeparture: tr("Los dos aeropuertos y la hora de salida coinciden con tu pase."),
    numberAndDate: tr("El número de vuelo y el día de salida coinciden con tu reserva.") };
  const tracker = ["numberAndDate", "reservationAndDeparture", "routeAndDeparture"].includes(data.match) && f.flightCode
    ? TripFlightStatus.tracker(f.flightCode, "", data.originDay) : "";
  const zone = Object.keys(f).some(key => key.endsWith("Date")) ? "<p>" + tr("Horas en {zone}.", { zone: esc(data.timezone) }) + "</p>" : "";
  return "<p>" + esc(match[data.match]) + "</p>" + zone + "<dl>" +
    rows.map(([key, value]) => "<dt>" + esc(key) + "</dt><dd>" + esc(value) + "</dd>").join("") +
    "</dl><p>" + tr("Datos del archivo guardado. Si recibes un pase más reciente, reemplázalo en tu cartera.") + "</p>" + tracker;
}

function renderWallet(id, state) {
  const booking = trip.bookings.find(b => b.id === id);
  const path = route("/bookings/" + encodeURIComponent(id) + "/wallet");
  modal(tr("Mi cartera"), '<p>' + esc(titleOf(booking)) + ' · ' + esc(booking.date) +
    '</p><p>' + tr("Guarda el pase que te ha enviado el operador. Solo tú puedes abrirlo desde TripPanel.") + '</p>' +
    '<section><h3>Apple Wallet</h3>' + (state.apple && booking.kind === "flight" ?
      button("wallet-boarding", tr("Consultar datos de embarque"), "", id) : "") + (state.apple ?
      '<div class="actions"><a class="button" href="' + esc(path) + '/apple.pkpass">' + tr("Abrir pase .pkpass") + '</a>' +
      button("wallet-remove-apple", tr("Quitar pase de Apple"), "", id) + '</div>' : '') +
    form("wallet-save", walletFields(id, state.version, "apple") +
      '<label class="full">' + tr("Archivo .pkpass (hasta 4 MiB)") + '<input name="pass" type="file" accept=".pkpass,application/vnd.apple.pkpass" required></label>',
      state.apple ? tr("Reemplazar pase de Apple") : tr("Guardar pase de Apple")) +
    '</section><section><h3>Google Wallet</h3><p>' + tr("Al abrir el pase irás a Google Wallet.") + '</p>' + (state.google ?
      '<div class="actions">' + button("wallet-google", tr("Abrir en Google Wallet"), "", id) +
      button("wallet-remove-google", tr("Quitar enlace de Google"), "", id) + '</div>' : '') +
    form("wallet-save", walletFields(id, state.version, "google") +
      control("url", tr("Enlace del operador a Google Wallet"), "url", "", true, 'maxlength="32768" autocomplete="off"'),
      state.google ? tr("Reemplazar enlace de Google") : tr("Guardar enlace de Google")) + '</section>' +
    button("detail", tr("Volver a la reserva"), "", id));
}

function newTrip() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const zones = new Set([zone, "UTC", ...(Intl.supportedValuesOf?.("timeZone") || [])]);
  modal(
    tr("Crear un viaje"),
    form(
      "trip",
      control("title", tr("Nombre del viaje"), "text", "", true) +
        control("name", tr("Tu nombre"), "text", "", true) +
        control(
          "date",
          tr("Fecha de inicio"),
          "date",
          new Date().toLocaleDateString("sv-SE"),
          true,
        ) + control("timezone", tr("Zona horaria"), "text", zone, true,
          'list="trip-zones" aria-describedby="zone-hint" autocomplete="off"') +
        `<datalist id="trip-zones">${[...zones].map(z => `<option value="${esc(z)}"></option>`).join("")}</datalist>
        <small class="full" id="zone-hint">${tr("Busca la ciudad de destino. Usaremos su hora para la agenda y los avisos.")}</small>`,
      tr("Crear viaje"),
    ),
  );
}
function tripSettings() {
  // La zona solo cambia en un viaje sin contenido con horas: cambiarla las movería.
  const zoned = trip.bookings.length || trip.planned.length || trip.ideas.length || trip.changes.length;
  const edit = trip.demo
    ? '<p class="tall">' + tr("El viaje de ejemplo no se puede editar.") + "</p>"
    : form(
      "trip-settings",
      control("title", tr("Nombre del viaje"), "text", trip.title, true, 'maxlength="160"') +
        control("date", tr("Fecha de inicio"), "date", trip.date, true) +
        control("timezone", tr("Zona horaria"), "text", trip.timezone, true, zoned ? "readonly" : "") +
        (zoned
          ? '<p class="full muted">' + tr("La zona horaria ya no se puede cambiar: movería las horas de lo que tiene el viaje.") + "</p>"
          : ""),
      tr("Guardar cambios"),
    );
  modal(
    tr("Datos del viaje"),
    edit + '<div class="actions">' + button("duplicate-trip", tr("Duplicar viaje")) +
      button("trip-delete-review", tr("Borrar el viaje"), "text-btn") + "</div>",
  );
}
function bookingOptions(content) {
  return content ? '<details class="full booking-options"><summary>' + tr("Detalles del trayecto") +
    '</summary><div class="form-grid">' + content + "</div></details>" : "";
}
function bookingFields(kind) {
  if (kind === "cruise") {
    return control("from", tr("Puerto de salida"), "text", "", true) + control("to", tr("Puerto de llegada"), "text", "", true) +
      control("depart", tr("Hora de salida"), "time", "", true) + control("arrive", tr("Hora de llegada"), "time", "", true) +
      control("arriveDate", tr("Fecha de llegada (si cambia el día)"), "date") +
      control("ship", tr("Nombre del barco")) + bookingOptions(control("cabin", tr("Camarote privado"))) +
      '<p class="full muted">' + tr("Introduce los horarios en la zona del viaje ({zone}).", { zone: esc(trip.timezone) }) + "</p>";
  }
  if (kind === "car") {
    return control("from", tr("Oficina de recogida"), "text", "", true) + control("to", tr("Oficina de devolución"), "text", "", true) +
      control("depart", tr("Hora de recogida"), "time", "", true) + control("arrive", tr("Hora de devolución"), "time", "", true) +
      control("arriveDate", tr("Fecha de devolución (si cambia el día)"), "date") +
      bookingOptions(control("pickupInstructions", tr("Instrucciones privadas de recogida"), "text", "", false, 'maxlength="500"') +
      control("returnInstructions", tr("Instrucciones privadas de devolución"), "text", "", false, 'maxlength="500"'));
  }
  if (TripAtlas.visits[kind]) {
    return control("location", kind === "restaurant" ? tr("Nombre del restaurante") : tr("Nombre de la actividad"), "text", "", true) +
      control("depart", tr("Hora de inicio"), "time", "", true) +
      control("arrive", tr("Hora de fin"), "time") + control("arriveDate", tr("Fecha de fin (si cambia el día)"), "date") +
      bookingOptions(control("address", tr("Dirección o punto de encuentro privado")) +
      control("partySize", tr("Plazas reservadas (privado)"), "number", "", false, 'min="1" step="1"'));
  }
  if (kind === "stay") {
    return control("location", tr("Lugar de estancia"), "text", "", true) +
      control("checkIn", tr("Hora de entrada"), "time") +
      control("checkOutDate", tr("Fecha de salida del alojamiento"), "date") +
      '<p class="full muted">' + tr("Si aún no sabes la hora de entrada, déjala en blanco. Podrás confirmarla después.") + "</p>";
  }
  const train = kind === "train";
  const boarding = boardingPoints[kind] ? boardingPoints[kind].map(([key, label]) => control(key, label)).join("") +
    control("baggageAllowance", tr("Equipaje incluido (privado)")) : "";
  return control("from", train ? tr("Estación de origen") : tr("Origen"), "text", "", true) +
    control("to", train ? tr("Estación de destino") : tr("Destino"), "text", "", true) +
    control("depart", tr("Hora de salida"), "time", "", kind !== "transfer") +
    control("arrive", tr("Hora de llegada"), "time") +
    control("arriveDate", tr("Fecha de llegada (si cambia el día)"), "date") +
    (train ? control("trainNumber", tr("Número de tren")) : "") +
    (kind === "flight"
      ? control("flightNumber", tr("Número de vuelo"), "text", "", false, 'placeholder="' + tr("Opcional con localizador") + '"') +
        '<div class="full"><p class="muted">' + tr("La agenda usa {zone}. Si tu billete tiene otra zona, convierte aquí sus horas locales.", { zone: esc(zoneCity(trip.timezone)) }) +
        "</p>" + button("ticket-times", tr("Convertir horas del billete"), "text-btn") + "</div>"
      : "") + bookingOptions(boarding +
      (train ? control("platform", tr("Andén de salida")) + control("seat", tr("Coche y asiento privados")) : "") +
      (kind === "flight" ? control("bagDropCloses", tr("Cierre de equipaje"), "time") +
        control("bagDropDate", tr("Fecha del cierre si es el día anterior"), "date") +
        control("departureTimezone", tr("Zona horaria del aeropuerto de salida (opcional)"), "text", "", false, 'placeholder="Asia/Tokyo"') : ""));
}
function ticketTimesDialog(trigger) {
  const leg = trigger.closest("[data-leg]");
  const booking = trigger.form;
  const input = key => leg ? leg.querySelector(`[data-leg-field="${key}"]`) : booking.elements.namedItem(key);
  dialogStep(() => modal(tr("Convertir horas del billete"), form("ticket-times",
    '<p class="full">' + tr("Copia la fecha y la hora locales de cada aeropuerto. Verás cómo quedarán en la agenda antes de aplicarlas.") + "</p>" +
    '<fieldset class="full"><legend>' + tr("Aeropuerto de salida") + '</legend><div class="form-grid">' +
    control("date", tr("Fecha local de salida"), "date", "", true) +
    control("depart", tr("Hora local de salida"), "time", "", true) +
    control("departureTimezone", tr("Zona horaria de salida"), "text", input("departureTimezone")?.value, true, 'placeholder="Europe/Madrid"') +
    control("bagDropCloses", tr("Hora local de cierre de equipaje"), "time") +
    control("bagDropDate", tr("Fecha local del cierre si cambia de día"), "date") + "</div></fieldset>" +
    '<fieldset class="full"><legend>' + tr("Aeropuerto de llegada") + '</legend><div class="form-grid">' +
    control("arriveDate", tr("Fecha local de llegada"), "date") +
    control("arrive", tr("Hora local de llegada"), "time") +
    control("arrivalTimezone", tr("Zona horaria de llegada"), "text", "", false, 'placeholder="Asia/Manila"') + "</div></fieldset>",
    tr("Ver horas en la agenda")) + '<section class="tall" data-ticket-preview aria-live="polite"></section>'),
  tr("Volver a la reserva"), trigger);
  const conversion = dialog.querySelector("form[data-form=ticket-times]");
  const preview = dialog.querySelector("[data-ticket-preview]");
  const requireArrival = () => {
    const arrival = Boolean(conversion.elements.arrive.value);
    conversion.elements.arriveDate.required = arrival;
    conversion.elements.arrivalTimezone.required = arrival;
    preview.replaceChildren();
  };
  conversion.addEventListener("input", requireArrival);
  conversion.applyTicketTimes = result => {
    const heading = document.createElement("h3");
    heading.textContent = tr("Horas en la agenda · {zone}", { zone: zoneCity(trip.timezone) });
    const times = document.createElement("dl");
    for (const [label, day, clock] of [
      [tr("Salida"), result.date, result.depart],
      [tr("Llegada"), result.arriveDate || result.date, result.arrive],
      [tr("Cierre de equipaje"), result.bagDropDate || result.date, result.bagDropCloses],
    ]) {
      if (!clock) continue;
      const term = document.createElement("dt"), value = document.createElement("dd");
      term.textContent = label;
      value.textContent = shortDate(day, true) + " · " + clock;
      times.append(term, value);
    }
    const apply = document.createElement("button");
    apply.type = "button";
    apply.textContent = tr("Aplicar a la reserva");
    apply.className = "primary";
    apply.onclick = () => {
      dialog.querySelector("[data-dialog-back]").click();
      input("bagDropDate").value = "";
      for (const [key, value] of Object.entries(result)) input(key).value = value;
      if (result.bagDropCloses) input("bagDropCloses").closest("details").open = true;
      updateBookingReview(booking);
    };
    preview.replaceChildren(heading, times, apply);
    apply.focus();
  };
}
function updateBookingReview(formElement) {
  const status = formElement.querySelector("[data-missing-fields]");
  if (!status) return;
  const missing = Array.from(formElement.querySelectorAll("[required]"))
    .filter((field) => !field.value.trim())
    .map((field) => field.getAttribute("aria-label") || field.labels[0].firstChild.textContent.trim());
  if (!formElement.querySelector('[name="travelers"]:checked')) missing.push(tr("Viajeros"));
  formElement.querySelectorAll("[data-leg]").forEach((leg, i) => {
    if (!leg.querySelector("[data-leg-person]:checked")) missing.push(tr("Viajeros del tramo {n}", { n: i + 2 }));
  });
  const message = missing.length
    ? tr("Falta completar {fields}.", { fields: new Intl.ListFormat(TripI18n.locale()).format(missing) }) : "";
  if (status.textContent !== message) status.textContent = message;
  status.hidden = !message;
}
function fieldLabel(field) {
  return field.getAttribute("aria-label") || field.labels?.[0]?.firstChild?.textContent.trim();
}
function validateBooking(formElement) {
  const summary = dialog.querySelector(".error");
  summary.replaceChildren();
  const problems = new Map();
  const legNumber = new Map(Array.from(formElement.querySelectorAll("[data-leg]"),
    (leg, index) => [leg, index + 2]));
  const identify = (field, label) => {
    const number = legNumber.get(field.closest("[data-leg]"));
    return number ? tr("Tramo {n} · {field}", { n: number, field: label }) : label;
  };
  for (const field of formElement.elements) {
    if (field.hasAttribute("aria-invalid")) field.removeAttribute("aria-invalid");
    if (!field.willValidate || (!field.required && field.validity.valid)) continue;
    const label = identify(field, fieldLabel(field));
    if ((field.required && !field.value.trim()) || field.validity.valueMissing) {
      problems.set(field, tr("Completa {field}.", { field: label }));
    } else if (!field.validity.valid) {
      problems.set(field, tr("Revisa el valor de {field}.", { field: label }));
    }
  }
  for (const leg of [formElement, ...legNumber.keys()]) {
    const main = leg === formElement;
    const peopleSelector = main ? '[name="travelers"]' : "[data-leg-person]";
    const traveler = leg.querySelector(peopleSelector);
    if (traveler && !leg.querySelector(peopleSelector + ":checked")) {
      problems.set(traveler, identify(traveler, tr("Selecciona los viajeros de la reserva.")));
    }
    const input = name => main ? leg.elements.namedItem(name) : leg.querySelector(`[data-leg-field="${name}"]`);
    if (input("kind").value === "flight" && !input("flightNumber").value.trim() &&
        !input("locator").value.trim() && !formElement.elements.commonLocator?.value.trim() &&
        !formElement.elements.locator.value.trim()) {
      const field = input("flightNumber");
      problems.set(field, identify(field, tr("Indica el número de vuelo o el localizador privado de la reserva.")));
    }
    if (input("kind").value === "flight") {
      const date = input("date").value, depart = input("depart").value;
      const closing = input("bagDropCloses"), day = input("bagDropDate");
      if (day.value && !closing.value) {
        problems.set(closing, identify(closing, tr("Indica la hora de cierre de equipaje o borra su fecha.")));
      } else if (date && day.value && day.value !== date) {
        if (Date.parse(date) - Date.parse(day.value) !== 86400000) {
          problems.set(day, identify(day, tr("El cierre de equipaje debe ser el día del vuelo o el anterior.")));
        }
      } else if (depart && closing.value > depart) {
        problems.set(day, identify(day, tr("El equipaje debe cerrar antes de la salida. Si cierra el día anterior, indica la fecha.")));
      }
    }
  }
  if (!problems.size) return true;
  const title = document.createElement("h3"), list = document.createElement("ul");
  title.textContent = tr("Revisa estos campos");
  for (const [field, message] of problems) {
    field.setAttribute("aria-invalid", "true");
    const item = document.createElement("li"), jump = document.createElement("button");
    jump.type = "button";
    jump.className = "text-btn";
    jump.textContent = message;
    jump.onclick = () => {
      field.closest("details")?.setAttribute("open", "");
      field.focus();
    };
    item.append(jump);
    list.append(item);
  }
  summary.append(title, list);
  summary.focus();
  return false;
}
function keepBookingFields(select, section, suggestions, configure) {
  let lastKind = select.value;
  const drafts = new Map();
  select.addEventListener("change", () => {
    const edited = Object.fromEntries(Array.from(section.querySelectorAll("input"), input =>
      [input.name || input.dataset.legField, input.value],
    ));
    drafts.set(lastKind, edited);
    const kind = select.value;
    const sameJourney = Object.fromEntries(
      ["from", "to", "depart", "arrive", "arriveDate"].filter(key => Object.hasOwn(edited, key)).map(key => [key, edited[key]]),
    );
    const values = drafts.get(kind) ?? { ...suggestions(kind), ...sameJourney };
    section.innerHTML = kind ? bookingFields(kind) : "";
    configure(section, values);
    lastKind = kind;
    updateBookingReview(select.form);
  });
}
function addBooking(draft = null, defaults = {}, plannedId = "") {
  const fields = draft?.fields ?? defaults;
  const kind = fields.kind || (draft ? "" : "flight");
  const mail = draft?.channel === "mail";
  const pasted = draft?.channel === "paste";
  const today = localStamp().slice(0, 10);
  const selectedDay = tab === "Viaje" && planDay ? planDay : trip.date > today ? trip.date : today;
  const original = !draft || pasted
    ? ""
    : mail
    ? (draft.fileIndex === ""
      ? ""
      : route(`/mail/${draft.id}/files/${draft.fileIndex}`))
    : route(`/imports/${draft.id}/document`);
  const evidence = draft
    ? `<section class="evidence"><h3>${
      pasted ? tr("Aportación original") : mail ? tr("Fuente del correo") : tr("Fuente del documento")
    }</h3>
    <p>${tr("Revisa los campos y selecciona a los viajeros que podrán consultar los datos privados.")}</p>
    ${draft.format === "ics" && fields.bagDropReview ? `<p>${esc(fields.bagDropReview)}</p>` : ""}
    ${pasted && !draft.text ? "" : `<details open><summary>${draft.format === "csv" || draft.format === "ics" ? sources[draft.format] : pasted ? tr("Texto pegado") : tr("Texto extraído")}</summary><pre>${
      esc(
        draft.text ||
          tr("No se ha reconocido texto. Puedes completar los campos a mano."),
      )
    }</pre></details>`}
    ${pasted && draft.url ? reservationLink(draft.url, tr("Consultar enlace original")) : ""}
    ${
      original
        ? `<a href="${esc(original)}">${tr("Descargar original")}</a>`
        : ""
    }</section>`
    : plannedId ? "<p>" + tr("Comprueba los horarios y selecciona a quienes figuran en la nueva reserva.") + "</p>"
    : '<div class="entry-switch">' + button("booking-import", tr("Importar reservas"), "text-btn") + "</div>";
  modal(
    plannedId ? tr("Confirmar reserva prevista") : draft ? tr("Revisar importación") : tr("Añadir reserva"),
    evidence + form(
      "booking",
      `${plannedId ? `<input type="hidden" name="planned" value="${esc(plannedId)}">` : ""}${draft ? '<p class="full muted" role="status" data-missing-fields hidden></p>' : ""}<label>${tr("Tipo")}<select aria-label="${tr("Tipo de reserva")}" name="kind" required>${
        draft ? '<option value="">' + tr("Elige el tipo de reserva") + "</option>" : ""
      }${
        Object.entries(types).map(([k, v]) =>
          `<option value="${k}">${v}</option>`
        ).join("")
      }</select></label>${control("date", tr("Fecha"), "date", draft ? "" : selectedDay, true)}
    <div id="kind-fields" class="form-grid full">${
        kind ? bookingFields(kind) : ""
      }</div>
    <fieldset class="full"><legend>${tr("Viajeros")}</legend>${
        trip.members.map((m) =>
          `<label class="check"><input type="checkbox" name="travelers" value="${
            esc(m.id)
          }" ${
            (defaults.travelers || (pasted || plannedId ? [] : [trip.me])).includes(m.id) ? "checked" : ""
          }>${esc(m.name)}</label>`
        ).join("")
      }</fieldset>
    ${control("locator", tr("Localizador privado"))}
    <p class="muted full">${tr("Si una hora opcional queda en blanco, aparecerá como pendiente.")}</p>
    <details class="full booking-options"><summary>${tr("Billete, enlace y notas")}</summary><div class="form-grid">
    ${control("provider", tr("Proveedor"))}${control("url", tr("Enlace privado de la reserva"), "url", "", false, 'maxlength="2048"')}${extraLinkFields()}<label class="full">${tr("Nota privada")}<textarea name="note" maxlength="1000"></textarea></label>
    ${
        draft
          ? `<input type="hidden" name="${mail ? "mail" : pasted ? "paste" : "draft"}" value="${
            esc(draft.id)
          }">${
            mail
              ? `<input type="hidden" name="fileIndex" value="${
                esc(draft.fileIndex)
              }">`
              : ""
          }`
          : '<label class="full">' + tr("Adjuntar billete PDF (hasta 4 MiB)") + '<input type="file" name="file" accept="application/pdf" aria-describedby="pdf-visibility"></label>' +
            '<p class="metadata full" id="pdf-visibility">' + tr("Todos los viajeros de la reserva podrán abrir este PDF. Para billetes individuales, guarda sin PDF y añade los documentos desde la ficha.") + "</p>"
      }</div></details>${plannedId ? "" : `<div data-shared-booking class="full" hidden>
      <p>${tr("El billete completo y el localizador común estarán disponibles para quien aporta la reserva y los viajeros de cualquiera de sus tramos. Las notas y asientos se guardan por tramo.")}</p>
      ${control("commonLocator", tr("Localizador común (si difiere del primer tramo)"))}</div>
      <div data-leg-list class="form-grid full"></div><button type="button" data-add-leg>${tr("Añadir otro tramo")}</button>`}`,
      draft || plannedId ? tr("Confirmar y guardar reserva") : tr("Guardar reserva"),
    ),
  );
  const formElement = dialog.querySelector("form");
  formElement.noValidate = true;
  if (draft) {
    const key = JSON.stringify([draft.channel, draft.id, draft.fileIndex]);
    const saved = reviewForms.get(key);
    if (saved) {
      reviewForms.delete(key);
      formElement.replaceWith(saved);
      return;
    }
    formElement.dataset.reviewKey = key;
  }
  formElement.elements.kind.value = kind;
  if (draft) {
    formElement.insertAdjacentHTML(
      "beforeend",
      button(
        mail ? "mail-receipt" : pasted ? "discard-paste" : "discard-import",
        mail ? tr("Volver al correo") : tr("Descartar borrador"),

        "text-btn",
        draft.id,
      ),
    );
  }
  for (const [name, value] of Object.entries(fields)) {
    if (name === "travelers") continue;
    const input = formElement.elements.namedItem(name);
    if (input) input.value = value;
  }
  setupBookingLegs(formElement, fields.additionalLegs || [], fields.commonLocator);
  const suggestedFields = (kind) => TripAtlas.visits[kind] && !TripAtlas.visits[fields.kind] && draft?.format === "ics"
    ? { ...fields, location: fields.summary || "", address: fields.address || fields.location || "" }
    : fields;
  keepBookingFields(formElement.elements.kind, formElement.querySelector("#kind-fields"), suggestedFields, (section, values) => {
    for (const input of section.querySelectorAll("input")) {
      if (Object.hasOwn(values, input.name)) input.value = values[input.name];
    }
  });
  if (draft) {
    for (const options of formElement.querySelectorAll(".booking-options")) {
      if (Array.from(options.querySelectorAll("input:not([type=hidden]), textarea")).some(field => field.value)) options.open = true;
    }
    updateBookingReview(formElement);
    formElement.addEventListener("input", () => updateBookingReview(formElement));
  }
}
function receivedStamp(value) {
  return new Date(value).toLocaleString(TripI18n.locale(), {
    timeZone: trip.timezone, dateStyle: "medium", timeStyle: "short",
  });
}
function mailHeadcounts(receipt) {
  // Compara solo cantidades explícitas de esta fuente privada. No deduce quién viaja.
  const text = receipt.subject + "\n" + receipt.body;
  const counts = new Set();
  const headcount = /^(?:(?:número de|n[º°.] de|number of|total de|total)\s+)?(?:viajeros|pasajeros|ocupantes|huéspedes|personas|passengers|guests|travell?ers)\s*[:=]\s*([1-9]\d{0,2})$/iu;
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(headcount);
    if (match) counts.add(Number(match[1]));
  }
  return [...counts].sort((a, b) => a - b).map(String);
}
function mailComparison(receipt, booking) {
  if (!booking?.private) return "";
  const reference = [sources[booking.source], nameOf(booking.contributor), legLabel(booking), shortDate(booking.date, true),
    hourOf(booking) || tr("Hora pendiente"), booking.flightNumber || booking.trainNumber];
  const counts = mailHeadcounts(receipt);
  const people = booking.travelers.length;
  const seats = booking.private.partySize;
  const discrepancy = counts.some(n => Number(n) !== (seats || people));
  return `<section class="notice${discrepancy ? " alert" : ""}">
    <h3>${tr("En la agenda")} · ${esc(titleOf(booking))}</h3>
    <p>${esc(reference.filter(Boolean).join(" · "))}</p>
    <p>${tr("Viajeros")} · ${esc(listText(booking.travelers.map(nameOf)))}</p>
    ${seats ? `<p>${esc(tr("Plazas en la reserva · {n}", { n: seats }))}</p>` : ""}
    ${discrepancy ? `<p>${esc(tr("Viajeros asignados · {actual}. Personas indicadas en el correo · {reported}.",
      { actual: people, reported: listText(counts) }))}</p><p>${tr("Revisa a quién cubre cada servicio. Se conservan ambas fuentes.")}</p>` : ""}
  </section>`;
}
function comparePrivateMail(panel, receipt, counts) {
  const tripId = trip.id;
  const current = () => dialog.open && panel.isConnected && panel.open && trip?.id === tripId;
  const output = panel.querySelector('[role="status"]');
  const select = panel.querySelector("select");
  // La bandeja solo contiene cabeceras. Se lee un segundo mensaje únicamente a petición del titular.
  let version = 0;
  panel.addEventListener("toggle", async () => {
    const request = ++version;
    select.parentElement.hidden = true;
    select.replaceChildren();
    output.textContent = "";
    if (!current()) return;
    output.textContent = tr("Cargando correos…");
    try {
      const { receipts } = await api(route("/mail"));
      if (!current() || request !== version) return;
      const others = receipts.filter(r => r.id !== receipt.id && !["discarded", "price-alert", "seat-alert"].includes(r.state));
      output.textContent = others.length ? "" : tr("No hay otro correo de reserva en tu bandeja de este viaje.");
      if (!others.length) return;
      select.add(new Option(tr("Elige un correo"), ""));
      for (const mail of others) {
        select.add(new Option([mail.subject || tr("Correo sin asunto"), receivedStamp(mail.received), mailStates[mail.state]].join(" · "), mail.id));
      }
      select.parentElement.hidden = false;
    } catch (error) {
      if (current() && request === version) output.textContent = error.message;
    }
  });
  select.addEventListener("change", async () => {
    const request = ++version;
    output.textContent = "";
    if (!select.value || !current()) return;
    output.textContent = tr("Cargando correos…");
    try {
      const other = await api(route("/mail/" + select.value));
      if (!current() || request !== version) return;
      const compared = mailHeadcounts(other);
      output.textContent = compared.length
        ? tr("Personas en este correo · {first}. En el otro · {second}.", { first: listText(counts), second: listText(compared) })
        : tr("El otro correo no indica una cantidad que podamos comparar.");
      if (compared.length && counts.join() !== compared.join()) {
        output.textContent += " " + tr("Revisa a quién cubre cada servicio. Se conservan ambas fuentes.");
      }
    } catch (error) {
      if (current() && request === version) output.textContent = error.message;
    }
  });
}
async function mailDialog() {
  const tripId = trip.id;
  const inbox = await api(route("/mail"));
  if (trip?.id !== tripId) return;
  const address = inbox.address
    ? `<label>${tr("Dirección personal de este viaje")}<input readonly value="${
      esc(inbox.address)
    }"></label>${button("mail-revoke", tr("Revocar dirección"))}`
    : inbox.available
    ? button("mail-enable", tr("Crear dirección de reenvío"))
    : "<p>" + tr("El reenvío directo requiere un dominio de recepción. Puedes importar un archivo de correo.") + "</p>";
  const items = inbox.receipts.map((r) =>
    `<div class="row"><div><strong>${
      esc(r.subject || tr("Correo sin asunto"))
    }</strong><small> · ${esc(mailStates[r.state])} · ${esc(receivedStamp(r.received))}</small></div>${
      button("mail-receipt", tr("Ver correo"), "", r.id, { name: [tr("Ver correo"), r.subject || tr("Correo sin asunto"), receivedStamp(r.received)].join(" · ") })
    }</div>`
  ).join("");
  modal(
    tr("Bandeja de correo"),
    address + (inbox.imap?.host || inbox.imap?.source ? button("imap", tr("Carpeta de correo")) : "") +
      form(
        "mail-upload",
        '<label class="full">' + tr("Correo en formato EML (hasta 4 MiB)") + '<input type="file" name="file" accept=".eml,message/rfc822" required></label>' +
        '<label>' + tr("Guardar como") + '<select name="alert"><option value="">' + tr("Correo de reserva") + '</option>' +
        '<option value="price-alert">' + tr("Alerta personal de precio") + '</option><option value="seat-alert">' + tr("Alerta personal de asiento") + '</option></select></label>',
        tr("Importar correo"),
      ) + items,
  );
}
function renderImap(settings) {
  const source = settings.source;
  const back = button("mail", tr("Volver a la bandeja"));
  if (!source) {
    modal(tr("Conectar una carpeta de correo"), '<p>' + tr("Proveedor de esta instalación: {host}. TripPanel leerá los mensajes existentes y los nuevos de la carpeta que elijas. Puedes crear una carpeta para este viaje y mover allí tus confirmaciones.", { host: esc(settings.host) }) + '</p>' +
      form("imap-connect", control("username", tr("Usuario del buzón"), "text", "", true, 'autocomplete="off" maxlength="254"') +
        control("password", tr("Contraseña de aplicación del buzón"), "password", "", true, 'autocomplete="new-password" maxlength="1024"') +
        control("folder", tr("Nombre de la carpeta"), "text", "", true, 'maxlength="255"') +
        '<label class="check full"><input type="checkbox" name="automatic"> ' + tr("Leer automáticamente cada 15 minutos") + '</label>' +
        '<p class="full muted">' + tr("La contraseña se guarda cifrada. La lectura conserva los mensajes y sus marcas en tu buzón.") + '</p>',
        tr("Conectar carpeta")) + back);
    return;
  }
  const status = { "": tr("Lista para la primera lectura."), ok: tr("Lectura al día."), more: tr("Quedan correos por leer.") };
  const stamp = source.checked ? new Date(source.checked * 1000).toLocaleString(TripI18n.locale()) : "";
  modal(tr("Carpeta de correo"), '<p><strong>' + esc(source.folder) + '</strong> · ' + esc(source.username) + '</p><p>' +
    esc(source.available ? (status[source.status] ?? source.status) : tr("El proveedor de esta conexión ya no está disponible.")) +
    '</p>' + (stamp ? '<p>' + tr("Última lectura: {time} · Procesados: {processed} · Omitidos: {skipped}", { time: esc(stamp), processed: source.processed, skipped: source.skipped }) + '</p>' : "") +
    (source.issue ? '<p>' + tr("Último correo omitido: {issue}", { issue: esc(source.issue) }) + '</p>' : "") +
    '<p>' + (source.automatic ? tr("Lectura automática: cada 15 minutos.") : tr("Lectura automática: desactivada.")) + '</p><div class="actions">' +
    (source.available ? button("imap-sync", source.status === "more" ? tr("Continuar lectura") : tr("Leer ahora"), "primary", source.id) +
      button(source.automatic ? "imap-stop" : "imap-start", source.automatic ? tr("Desactivar lectura automática") : tr("Activar lectura automática"), "", source.id) : "") +
    button("imap-disconnect", tr("Desconectar carpeta"), "", source.id) + '</div>' + back);
}

async function changeImap(data) {
  const header = dialog.querySelector("header");
  const settings = await api(route("/mail/imap"), data);
  if (data?.action === "sync") await refresh();
  if (header?.isConnected && dialog.open) {
    if (data?.action === "disconnect") return mailDialog();
    renderImap(settings);
  }
}

async function mailReceiptDialog(id, isCurrent = () => true) {
  const tripId = trip.id;
  const r = await api(route("/mail/" + id));
  if (trip?.id !== tripId || !isCurrent()) return false;
  const open = ["review", "ambiguous"].includes(r.state);
  const hidden = `<input type="hidden" name="id" value="${esc(id)}">`;
  const files = r.files.map((f) =>
    `<p><a href="${route(`/mail/${id}/files/${f.idx}`)}">${esc(f.name)}</a></p>`
  ).join("");
  const choices = trip.bookings.filter((b) => b.private).map((b) =>
    `<option value="${esc(b.id)}">${
      esc([titleOf(b), legLabel(b), b.date, hourOf(b), b.flightNumber || b.trainNumber, b.private.locator].filter(Boolean).join(" · "))
    }</option>`
  ).join("");
  const select = r.files.length
    ? `<label>${tr("Fuente para la reserva")}<select name="fileIndex"><option value="">${tr("Solo texto del correo")}</option>${
      r.files.map((f) => `<option value="${f.idx}">${esc(f.name)}</option>`)
        .join("")
    }</select></label>`
    : "";
  const comparison = `<div class="full" data-mail-comparison role="status" aria-atomic="true">${
    mailComparison(r, trip.bookings.find(b => b.id === r.booking))
  }</div>`;
  const counts = mailHeadcounts(r);
  const compare = counts.length && !["price-alert", "seat-alert"].includes(r.state)
    ? `<details data-private-counts><summary>${tr("Comparar viajeros con otro correo")}</summary>
       <label hidden>${tr("Otro correo de este viaje")}<select></select></label>
       <p role="status" aria-atomic="true"></p></details>` : "";
  const review = open
    ? form("mail-draft", hidden + select, tr("Preparar reserva nueva")) + (choices
      ? form(
        "mail-link",
        hidden +
          `<label class="full">${tr("Reserva existente")}<select name="booking" required><option value="">${tr("Elige una reserva")}</option>${choices}</select></label>` + comparison,
        tr("Vincular a esta reserva"),
      )
      : "")
    : "";
  modal(
    r.subject || tr("Correo sin asunto"),
    `<p><strong>${esc(mailStates[r.state])}</strong> · ${esc(receivedStamp(r.received))}</p>
    ${open ? "" : comparison}${
      r.sender
        ? `<p>${esc(r.sender)} · ${
          r.verified
            ? tr("Verificado por el servidor de correo")
            : tr("Remitente sin verificar")
        }</p>`
        : ""
    }<section class="evidence"><pre>${
      esc(r.body)
    }</pre>${files}</section>${compare}${review}${
      open || ["price-alert", "seat-alert"].includes(r.state) ? button("mail-discard", tr("Descartar correo"), "text-btn", id) : ""
    }${
      r.booking ? button("detail", r.state === "cancelled" ? tr("Ver historial") : tr("Ver reserva"), "", r.booking) : ""
    }${button("mail", tr("Volver a la bandeja"))}`,
  );
  if (compare) comparePrivateMail(dialog.querySelector("[data-private-counts]"), r, counts);
  const link = dialog.querySelector('[data-form="mail-link"] select');
  link?.addEventListener("change", () => {
    dialog.querySelector("[data-mail-comparison]").innerHTML = mailComparison(r, trip.bookings.find(b => b.id === link.value));
  });
  return true;
}
async function mailRuleDialog(id) {
  const { sender } = await api(route("/mail-rule/" + id));
  modal(
    tr("Regla de correo"),
    "<p>" + tr("Esta regla permite aplicar una reprogramación cuando el servidor de correo verifica al proveedor y coinciden el localizador, la fecha, el vuelo y la hora anterior. Deja el remitente vacío para desactivarla.") + "</p>" +
      form(
        "mail-rule",
        `<input type="hidden" name="id" value="${esc(id)}">` +
          control("sender", tr("Remitente autorizado"), "email", sender),
        tr("Guardar regla"),
      ),
  );
}
function fileImportKind(file) {
  const extension = file.name.split(".").at(-1).toLowerCase();
  if (["ics", "csv"].includes(extension)) return "calendar";
  if (["pdf", "png", "jpg", "jpeg"].includes(extension)) return "document";
  return extension === "eml" ? "mail" : "";
}
function bookingImport() {
  modal(
    tr("Importar reservas"),
    form(
      "booking-import",
      '<label class="full">' + tr("Archivos de la reserva") + '<input type="file" name="files" multiple required accept=".pdf,.png,.jpg,.jpeg,.eml,.ics,.csv" aria-describedby="booking-import-limits"></label>' +
      '<p class="muted full" id="booking-import-limits">' + tr("Hasta 50 archivos. PDF, PNG, JPG y EML admiten 4 MiB por archivo. Los ICS y CSV admiten 512 KiB y 200 entradas.") + '</p>' +
      '<p class="muted full" role="status" data-import-selection hidden></p>' +
      '<details class="full"><summary>' + tr("Formato CSV") + "</summary><p>" + tr("Puedes cargar el itinerario exportado por Tripsy o el CSV del conversor de TripWaffle para TripIt. Para tu propia tabla, usa fechas AAAA-MM-DD y horas HH:MM.") +
      '</p><pre>id,tipo,fecha,origen,destino,salida\nferry-1,ferry,2027-02-09,Bohol,Leyte,10:35</pre></details>',
      tr("Preparar importación"),
    ) + '<div class="actions entry-switch">' + button("paste", tr("Pegar texto o enlace")) + button("bulk-import", tr("Ver mis lotes")) + "</div>",
  );
  const input = dialog.querySelector('[name="files"]');
  const selection = dialog.querySelector("[data-import-selection]");
  input.addEventListener("change", () => {
    const file = input.files[0];
    selection.hidden = !file;
    if (!file) return;
    const limits = {
      calendar: tr("Hasta 512 KiB y 200 entradas por archivo."),
      document: tr("Hasta 4 MiB. En un PDF se revisan las cuatro primeras páginas. La lectura se realiza en este servidor."),
      mail: tr("Hasta 4 MiB por correo."),
    };
    selection.textContent = input.files.length === 1
      ? file.name + " · " + (limits[fileImportKind(file)] || tr("Formato no admitido."))
      : tr("{n} archivos seleccionados. Verás el progreso y podrás pausar el envío.", { n: input.files.length });
  });
}
async function reviewCapturedBooking(source, draft) {
  if (!source.isConnected || !dialog.open) return;
  try {
    await refresh();
  } catch (error) {
    if (!source.isConnected || !dialog.open) return;
    if (draft.booking) {
      showError(error);
      return;
    }
    feedback(tr("El borrador está guardado. Puedes revisar sus datos aquí."));
  }
  if (!source.isConnected || !dialog.open) return;
  dialogStep(() => {
    if (draft.booking) {
      detail(draft.booking);
      feedback(trip.cancelled?.some(b => b.id === draft.booking)
        ? tr("Cancelada en TripPanel") : tr("Esta aportación ya está guardada en la reserva."));
    } else {
      addBooking(draft);
    }
  }, tr("Volver a la importación"), source.querySelector("button.primary"));
}
function assistantList(credentials, single, tripTitle) {
  const day = (stamp) => new Date(stamp * 1000).toLocaleString(TripI18n.locale(), { dateStyle: "short", timeStyle: "short" });
  const permission = {read: tr("Lectura"), contribute: tr("Aportación"), review: tr("Revisión"),
    manage: tr("Crear viajes y editar los tuyos"), delete: tr("Borrar en dos pasos los viajes que has creado")};
  const here = {...permission, manage: tr("Editar este viaje"), delete: tr("Borrar este viaje en dos pasos")};
  const states = {active: tr("Activa"), expired: tr("Caducada"), suspended: tr("Suspendida"), limited: tr("Acceso limitado")};
  return credentials.map((k) => {
    // La hora del dispositivo puede diferir de la que valida los accesos.
    const status = k.status;
    const inactive = status === "suspended" || status === "expired";
    const oauth = k.kind === "oauth";
    const global = single ? k.accountWide : !k.trip;
    const scope = global ? tr("Todos tus viajes") : single ? tripTitle : k.tripTitle || tr("Viaje no disponible");
    const contextual = single && global && !inactive;
    const rights = (inactive ? k.scopes : k.effectiveScopes || k.scopes).map(key => (contextual ? here : permission)[key]).join(" · ");
    const rightsTitle = inactive ? tr("Permisos anteriores") : contextual ? tr("Permisos en este viaje") : tr("Permisos actuales");
    const expiry = status === "expired" ? tr("Caducó el {date}", { date: day(k.expires) }) : tr("Caduca el {date}", { date: day(k.expires) });
    const used = k.used ? tr("Último uso el {date}", { date: day(k.used) }) : tr("Sin uso registrado");
    const recovery = k.recovery === "membership" ? tr("Pide una invitación para recuperar el acceso al viaje.") :
      k.recovery === "registration" ? tr("Pide al administrador que revise el registro de este asistente.") :
      oauth ? tr("Para reconectar, vuelve a autorizar desde tu asistente.") : tr("Para reconectar, crea una clave nueva.");
    const remove = status === "expired" ? tr("Quitar") : global && single ? tr("Revocar en todos los viajes") : tr("Revocar");
    const action = single && !global ? "revoke-assistant" : "revoke-account-assistant";
    return `<div class="row connection"><div class="row-body" id="access-${esc(k.id)}">
      <strong>${esc(k.label)}</strong> <span class="pill ${status === "active" ? "" : "amber"}">${states[status]}</span>
      <small>${oauth ? "OAuth" : tr("Clave manual")} · ${esc(scope)}</small>
      <small>${rightsTitle} · ${esc(rights || tr("Sin permisos"))}</small>
      <small>${esc(expiry)} · ${esc(used)}</small>
      ${status === "limited" ? `<small>${tr("Tu papel en el viaje limita los permisos concedidos.")}</small>` : ""}
      ${inactive ? `<small>${recovery}</small>` : ""}
      ${status === "suspended" && k.recovery ? `<small>${tr("Revoca esta conexión si quieres impedir que vuelva a activarse.")}</small>` : ""}
    </div><div class="actions">${oauth && inactive && !k.recovery
      ? button("reconnect-oauth", tr("Reconectar"), "", k.id, { description: "access-" + k.id }) : ""}
    ${button(action, remove, "", k.id, { description: "access-" + k.id })}</div></div>`;
  }).join("") || `<p class="metadata">${tr("Aún no hay conexiones.")}</p>`;
}
function credentialForm(single) {
  const choices = [["read", single ? tr("Consultar viajeros, horarios y cambios") : tr("Consultar tus viajes, viajeros, horarios y cambios")],
    ["contribute", tr("Añadir reservas, importar correos, proponer cambios o cancelaciones y añadir o sustituir tus documentos eligiendo con qué viajeros compartirlos")],
    ["review", tr("Aprobar cambios y cancelaciones en TripPanel")]];
  if (!single) choices.push(["manage", tr("Crear viajes y editar los tuyos")], ["delete", tr("Borrar en dos pasos los viajes que has creado")]);
  return form(
    single ? "credential" : "account-credential",
    control("label", tr("Nombre del asistente"), "text", "", true, 'maxlength="80"') +
      `<fieldset class="full"><legend>${tr("Permisos")}</legend>${
        choices.map(([scope, label]) =>
          `<label class="check"><input type="checkbox" name="scopes" value="${scope}" ${
            scope === "read" ? "checked" : ""
          }>${esc(label)}</label>`
        ).join("")
      }${single ? "" : `<p class="metadata">${tr("Si permites borrar, el asistente puede completar ambos pasos sin otra confirmación en la web.")}</p>`}
      <p role="alert" data-permissions-error></p></fieldset>`,
    tr("Crear credencial"),
  );
}
function updateManualPermissions(center, role, title) {
  center.tripTitle = title;
  center.querySelector("[data-manual-scope]").textContent = tr("Solo para {title} · 30 días", { title });
  for (const input of center.querySelectorAll('input[name="scopes"]')) {
    const allowed = input.value === "read" || role === "reviewer" || (input.value === "contribute" && role === "contributor");
    if (!allowed) {
      if (input === document.activeElement) center.querySelector('input[value="read"]').focus();
      input.checked = false;
    }
    input.disabled = !allowed;
    input.closest("label").hidden = !allowed;
  }
}
function oauthNotice(enabled, clients) {
  if (!enabled) return `<section class="oauth-setup"><h3>${tr("OAuth sin configurar")}</h3>
    <p>${tr("El administrador debe registrar tu asistente y su dirección de retorno. Mientras tanto, puedes usar una clave manual.")}</p>
    <details><summary>${tr("Información para el administrador")}</summary>
    <p>${tr("Configura TRIPPANEL_MCP_CLIENTS en el servidor con el identificador del cliente y su URL de retorno exacta.")}</p>
    <code>${esc(location.origin + "/mcp")}</code></details></section>`;
  return `<section class="oauth-setup"><h3>${tr("Conectar con OAuth")}</h3>
    ${clients?.length ? `<p class="metadata">${tr("Clientes registrados")} · ${esc(clients.join(", "))}</p>` : ""}
    <p>${tr("Añade esta URL en tu asistente como servidor MCP y elige OAuth.")}</p>
    ${copyLinkField(tr("URL del servidor"), tr("Copiar URL"), "mcp", location.origin + "/mcp")}
    <p role="status" data-copy-status></p>
    <p>${tr("Elige un viaje y revisa los permisos en TripPanel. El acceso dura una hora. Para renovarlo, vuelve a conectar desde el asistente.")}</p>
    ${!trips.length ? `<p><strong>${tr("Primero crea un viaje o acepta una invitación.")}</strong></p>` : ""}</section>`;
}
function connectionWarning(message) {
  const center = dialog.open && dialog.querySelector(".assistant-center");
  if (!center) return;
  ++center.connectionVersion;
  center.querySelector("[data-connections-warning]").textContent = message;
}
async function updateConnections(center, removeId) {
  const path = center.dataset.path;
  const single = path !== "/api/credentials";
  const list = center.querySelector("[data-connections]");
  const status = center.querySelector("[data-connections-status]");
  if (removeId) {
    const account = center.credentials.find(k => k.id === removeId)?.accountWide;
    await api((account ? "/api/credentials" : path) + "/" + removeId + "/revoke", {});
    if (!dialog.open || !center.isConnected) return;
    // El POST ya confirmó la baja. Descartar lecturas en vuelo y no depender
    // de una segunda petición para retirar la conexión de la pantalla.
    ++center.connectionVersion;
    center.credentials = center.credentials.filter(k => k.id !== removeId);
    status.textContent = tr("Conexión eliminada.");
  } else {
    const version = ++center.connectionVersion;
    let response;
    try {
      response = await api(path);
    } catch (error) {
      if (!dialog.open || !center.isConnected || version !== center.connectionVersion) return;
      if (single && error.status === 404) {
        modal(tr("Viaje no disponible"), button("assistants", tr("Asistentes de todos tus viajes")));
        return;
      }
      connectionWarning(tr("No se ha podido actualizar el estado de las conexiones."));
      return;
    }
    if (!dialog.open || !center.isConnected || version !== center.connectionVersion) return;
    const { credentials, accountCredentials = [], oauth, clients, tripTitle, role } = response;
    center.querySelector("[data-connections-warning]").textContent = "";
    center.credentials = credentials.concat(accountCredentials);
    if (single) updateManualPermissions(center, role ?? me().role, tripTitle ?? trip.title);
    const setup = oauthNotice(oauth, clients);
    if (setup !== center.setup) {
      const old = center.querySelector(".oauth-setup");
      const focused = old.contains(document.activeElement);
      center.setup = setup;
      old.outerHTML = setup;
      if (focused) center.querySelector(".oauth-setup :is(summary, [data-link])").focus({ preventScroll: true });
    }
  }
  const focus = list.contains(document.activeElement) && document.activeElement.dataset.id;
  const rows = assistantList(center.credentials, single, center.tripTitle);
  if (rows !== center.connectionRows) {
    center.connectionRows = rows;
    list.innerHTML = rows;
    if (focus || removeId) {
      const next = [...list.querySelectorAll("button")].find(el => el.dataset.id === focus);
      (next || status).focus({ preventScroll: true });
    }
  }
}
async function assistantsCenter(single) {
  const generation = loadGeneration, context = trip?.id;
  const previous = dialog.open ? dialog.querySelector("#dialog-title") : null;
  const path = single ? route("/credentials") : "/api/credentials";
  const { credentials: local, accountCredentials = [], oauth, clients, tripTitle, role } = await api(path);
  const credentials = local.concat(accountCredentials);
  if (trip?.id !== context || loadGeneration !== generation || previous !== (dialog.open ? dialog.querySelector("#dialog-title") : null)) return;
  const title = tripTitle ?? trip?.title;
  const rows = assistantList(credentials, single, title);
  const existing = `<section><h3>${tr("Tus conexiones")}</h3>
    <p role="status" data-connections-warning></p>
    <p role="status" tabindex="-1" data-connections-status></p>
    <div data-connections>${rows}</div></section>`;
  const setup = oauthNotice(oauth, clients);
  modal(
    single ? tr("Asistentes de este viaje") : tr("Asistentes"),
    `<div class="assistant-center" data-path="${esc(path)}">
      ${credentials.length ? existing + setup : setup + existing}
      <details class="manual-setup"><summary>${tr("Opciones avanzadas · Crear clave manual")}</summary>
        <p><strong data-manual-scope>${single ? "" : tr("Todos tus viajes actuales y futuros · 30 días")}</strong></p>
        <p>${tr("El asistente actúa con tu papel en cada viaje. Marca solo lo que necesite.")}</p>
        ${accountMode ? `<p>${tr("Account te pedirá confirmación. Si se cierra esa sesión o pierdes acceso al grupo, tendrás que crear otra clave.")}</p>` : ""}
        ${credentialForm(single)}
      </details>
      ${single ? button("assistants", tr("Asistentes de todos tus viajes"), "text-btn") : ""}
    </div>`,
  );
  const center = dialog.querySelector(".assistant-center");
  Object.assign(center, { credentials, setup, connectionRows: rows, connectionVersion: 0 });
  if (single) updateManualPermissions(center, role ?? me().role, title);
  const manual = center.querySelector(".manual-setup");
  manual.addEventListener("change", () => manual.querySelector("[data-permissions-error]").textContent = "");
}
function connectDialog(token) {
  modal(
    tr("Conectar por MCP"),
    `<p>${tr("En tu cliente MCP selecciona Streamable HTTP y usa estos datos. La credencial solo se muestra al crearla.")}</p>
    <label class="tall">${tr("URL del servidor")}<input readonly value="${
      esc(location.origin + "/mcp")
    }"></label>
    <label class="tall">${tr("Cabecera Authorization")}<input readonly value="Bearer ${
      esc(token)
    }"></label>`,
  );
}
async function collectAssistant(path) {
  try {
    const { token } = await api(path, {});
    connectDialog(token);
  } catch (error) {
    feedback(error.message);
  }
}
function alertFields(prefs) {
  return (
    '<label>' + tr("Antelación") + '<select name="lead">' +
    [[30, tr("30 minutos")], [60, tr("1 hora")], [120, tr("2 horas")], [1440, tr("1 día")]].map(
      ([n, v]) =>
        '<option value="' + n + '"' +
        (n === (prefs.lead ?? 60) ? " selected" : "") + ">" + v + "</option>",
    ).join("") + "</select></label>" +
    '<fieldset class="full"><legend>' + tr("Reservas con recordatorio") + "</legend>" +
    Object.entries(types).map(([k, v]) =>
      '<label class="check"><input type="checkbox" name="kinds" value="' + k +
      '"' + ((!prefs.kinds || prefs.kinds.includes(k)) ? " checked" : "") + ">" +
      esc(v) + "</label>"
    ).join("") + "</fieldset>" +
    '<label class="check full"><input type="checkbox" name="changes"' +
    (prefs.changes !== false ? " checked" : "") +
    ">" + tr("Avisarme de cambios confirmados en mis reservas") + "</label>"
  );
}
async function notificationDialog() {
  const prefs = await api(route("/notifications"));
  const states = {
    queued: tr("En cola"),
    accepted: tr("Aceptado por el servidor de correo"),
    expired: tr("Ha caducado"),
    failed: tr("El servidor ha rechazado el mensaje"),
    uncertain: tr("Entrega sin confirmar"),
  };
  const summary = prefs.delivery
    ? "<p>" + tr("Último envío") + " · " + esc(states[prefs.delivery]) + "</p>"
    : "";
  const disable = prefs.state !== "off"
    ? button("disable-emails", tr("Desactivar avisos"), "text-btn")
    : "";
  if (!prefs.available) {
    modal(
      tr("Avisos por correo"),
      "<p>" + tr("El administrador debe configurar el correo de salida en esta instalación.") + "</p>" +
        disable,
    );
    return;
  }
  if (prefs.state === "pending") {
    modal(
      tr("Verificar correo"),
      "<p>" + tr("Introduce el código enviado a {address}. Caduca en 15 minutos.", { address: esc(prefs.address) }) +
        "</p>" + summary +
        form(
          "verify-email",
          control("code", tr("Código de verificación"), "text", "", true),
          tr("Verificar dirección"),
        ) +
        button("resend-email", tr("Solicitar otro código")) + disable,
    );
    return;
  }
  const active = prefs.state === "active";
  const fields =
    (active
      ? '<p class="full">' + esc(prefs.address) + "</p>"
      : control("address", tr("Tu correo"), "email", "", true)) +
    alertFields(prefs);
  modal(
    tr("Avisos por correo"),
    form(
      active ? "email-prefs" : "email-subscribe",
      fields,
      active ? tr("Guardar preferencias") : tr("Enviar código"),
    ) + summary + disable,
  );
}
function copyLinkField(label, actionLabel, id, link) {
  const field = id === "mcp"
    ? `<textarea readonly rows="3" data-link="mcp">${esc(link)}</textarea>`
    : `<input readonly data-link="${esc(id)}" value="${esc(link)}">`;
  return `<div class="copy-link"><label>${esc(label)}${field}</label>
    ${button("copy-link", actionLabel, "", id)}</div>`;
}
async function copyDialogLink(id) {
  const input = Array.from(dialog.querySelectorAll("[data-link]")).find(el => el.dataset.link === id);
  const status = dialog.querySelector("[data-copy-status]");
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent = id === "calendar" ? tr("Enlace del calendario copiado.") : tr("Enlace copiado.");
  } catch {
    if (!input.isConnected) return;
    input.focus();
    input.select();
    status.textContent = tr("Enlace seleccionado. Usa el comando Copiar de tu dispositivo.");
  }
}
function shareDialog() {
  const path = trip.share ? `${location.origin}/s/${trip.share}` : "";
  modal(
    tr("Compartir viaje"),
    `<section class="share-section"><h3>${tr("Invitar a una persona")}</h3>
    <p>${tr("Envía una invitación de un solo uso y elige qué podrá hacer esa persona.")}</p>
    ${button("invite", tr("Invitar a una persona"))}</section>
    <section class="share-section"><h3>${tr("Compartir horarios")}</h3>
    <p>${tr("Quien tenga el enlace podrá consultar las horas del grupo y suscribirse al calendario.")}</p>
    ${
      path
        ? `${copyLinkField(tr("Enlace de lectura"), tr("Copiar enlace de lectura"), "share", path)}
    ${copyLinkField(tr("Calendario ICS"), tr("Copiar enlace del calendario"), "calendar",
      path + "/calendar.ics" + (TripI18n.lang === "en" ? "?lang=en" : ""))}
    <p class="metadata" role="status" data-copy-status></p>
    <div class="actions"><a class="button" target="_blank" rel="noreferrer" href="${
          esc(path)
        }">${tr("Abrir resumen")}</a>${
          button("share-revoke", tr("Revocar ambos enlaces"))
        }</div>`
        : `<div class="tall actions"><a class="button" href="${esc(route("/share/preview"))}" target="_blank" rel="noreferrer">${tr("Ver qué se compartirá")}</a>${
          button("share-create", tr("Crear enlace de lectura"), "primary")
        }</div>`
    }</section>`,
  );
}
function inviteDialog() {
  const pending = trip.members.filter((m) => !m.joined);
  modal(
    tr("Invitar al viaje"),
    form(
      "invite",
      `<label class="full">${tr("Persona")}<select name="member"><option value="">${tr("Nueva persona")}</option>${
        pending.map((m) =>
          `<option value="${esc(m.id)}">${esc(m.name)} · ${
            invitationRoles[m.role]
          }</option>`
        ).join("")
      }</select></label>
    <div class="form-grid full" id="new-person">${
        control("name", tr("Nombre"), "text", "", true)
      }<label>${tr("Permiso")}<select name="role">${Object.entries(invitationRoles).map(([role, label]) =>
        `<option value="${role}">${esc(label)}</option>`).join("")}</select></label></div>`,
      tr("Generar invitación"),

    ) + button("share", tr("Volver a compartir"), "text-btn"),
  );
}
// Opciones de qué incluir en la copia: ideas y notas van en femenino; los costes, en masculino.
function sharingOptions(masculine) {
  return [
    ["none", masculine ? tr("Ninguno") : tr("Ninguna")],
    ["personal", tr("Solo personales")],
    ["shared", masculine ? tr("Solo compartidos") : tr("Solo compartidas")],
    ["all", masculine ? tr("Personales y compartidos") : tr("Personales y compartidas")],
  ].map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
}
function offlineDocuments(selected) {
  let position = 0;
  return trip.bookings.flatMap(b => boardingDocuments(b).filter(() => !selected || selected.has(position++)).map(doc => {
    const title = [titleOf(b), shortDate(b.date, true), hourOf(b), b.flightNumber || b.trainNumber,
      doc.name, documentAudience(doc)].filter(Boolean).join(" · ");
    return { id: doc.id, label: doc.previous ? tr("Anterior al cambio · {name}", { name: title }) : title };
  }));
}
// Guardamos posiciones, nunca nombres, archivos, identificadores de billete ni datos de reserva.
// Si la agenda cambia no se pueden asociar esas posiciones a los documentos actuales.
const copyKey = owner => "trippanel.copy.v1." + owner;
function lastCopy() {
  try {
    if (!trip.offlineCopy) return null;
    const copy = JSON.parse(localStorage.getItem(copyKey(trip.offlineCopy.owner)));
    if (!copy || !Number.isFinite(copy.time) || !Number.isFinite(new Date(copy.time).getTime()) ||
        !["ZIP", "HTML"].includes(copy.format) || !Array.isArray(copy.selected) ||
        !copy.selected.every(Number.isSafeInteger)) return null;
    return { ...copy, stale: copy.version !== trip.offlineCopy.version };
  } catch {
    return null;
  }
}
function copySummary(copy) {
  if (!copy) return "";
  const date = new Date(copy.time).toLocaleString(TripI18n.locale(), {
    timeZone: trip.timezone, dateStyle: "medium", timeStyle: "short",
  });
  const docs = copy.stale || !copy.selected.length ? [] : offlineDocuments(new Set(copy.selected));
  const count = tr("Billetes incluidos · {n}", { n: copy.selected.length });
  return `<div class="copy-summary">
    <p>${esc(tr("Última copia generada en este navegador · {format}", { format: copy.format }))}</p>
    <p class="metadata">${esc(date)} · ${esc(trip.timezone)}</p>
    ${copy.stale ? `<p class="copy-stale"><strong>${tr("La agenda o los billetes han cambiado. Descarga una copia nueva.")}</strong></p>` : ""}
    ${docs.length ? `<details><summary>${esc(count)}</summary><ul>${docs.map(doc => "<li>" + esc(doc.label) + "</li>").join("")}</ul></details>` : `<p>${esc(count)}</p>`}
    <p class="metadata">${tr("Comprueba en Archivos que la descarga terminó y que puedes abrir los billetes sin conexión.")}</p></div>`;
}
function offlineCard(copy = lastCopy()) {
  const hint = airportMode ? tr("Antes de salir, descarga y abre la copia con tus billetes. Si pierdes cobertura, abre los archivos guardados en tu dispositivo.") :
    tr("Lleva una copia de la agenda y los billetes que elijas.");
  return `<section class="panel stack" data-copy-card><h2>${tr("Sin conexión")}</h2>
    ${copySummary(copy) || `<p class="muted">${hint}</p>`}
    <div>${button("offline", copy?.stale ? tr("Actualizar copia") : tr("Guardar copia"))}</div></section>`;
}
function refreshCopySummary() {
  const card = app.querySelector("[data-copy-card]");
  if (card) {
    const focused = card.contains(document.activeElement);
    const returnHere = card.contains(dialogOrigin);
    card.outerHTML = offlineCard();
    const button = app.querySelector("[data-copy-card] button");
    if (returnHere) dialogOrigin = button;
    if (focused) button.focus({ preventScroll: true });
  }
  const summary = dialog.querySelector("[data-copy-summary]");
  if (summary) summary.innerHTML = copySummary(lastCopy());
}
window.addEventListener("storage", event => {
  if (trip?.offlineCopy && (event.key === null || event.key === copyKey(trip.offlineCopy.owner))) refreshCopySummary();
});
function trackCopy(form, docs, submitter) {
  const action = submitter?.getAttribute("formaction") || form.action;
  if (!navigator.onLine || !trip.offlineCopy || action.endsWith("/export.zip")) return;
  const { owner, version } = trip.offlineCopy;
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
  form.elements.receipt.value = nonce;
  const ids = new Set(new FormData(form).getAll("doc"));
  const selected = docs.flatMap((doc, index) => ids.has(doc.id) ? [index] : []);
  const format = action.endsWith("/offline") ? "HTML" : "ZIP";
  // El navegador gestiona el fichero directamente, sin cargar el ZIP entero en memoria.
  // El acuse temporal solo confirma que el servidor terminó de generarlo.
  let attempts = 0;
  const timer = setInterval(() => {
    if (++attempts >= 200 || trip?.offlineCopy?.owner !== owner) {
      clearInterval(timer);
      return;
    }
    try {
      const ack = document.cookie.split("; ").find(value => value.startsWith("tp_copy=" + nonce + "."));
      if (!ack) return;
      clearInterval(timer);
      document.cookie = "tp_copy=; Path=/; Max-Age=0; SameSite=Strict";
      const [, stamp, generated] = ack.split(".");
      const time = Number(stamp);
      if (lastCopy()?.time > time) return;
      // Una edición concurrente puede haber cambiado los índices entre la selección y el envío.
      const record = { time, format, selected, version: generated === version ? version : null };
      localStorage.setItem(copyKey(owner), JSON.stringify(record));
      refreshCopySummary();
    } catch {
      clearInterval(timer); // El bloqueo del almacenamiento no debe impedir descargar la agenda.
    }
  }, 300);
}
function offlineDialog() {
  const summary = `<div data-copy-summary aria-live="polite">${copySummary(lastCopy())}</div>`;
  if (!navigator.onLine) {
    modal(tr("Sin conexión"), summary + "<p>" + tr("Abre la copia que descargaste en Archivos. Para guardar una copia nueva necesitas conexión.") + "</p>");
    return;
  }
  const docs = offlineDocuments();
  modal(
    tr("Guardar copia del viaje"),
    `${summary}<form class="offline-form" method="get" action="${esc(route("/offline.zip"))}">
    <input type="hidden" name="receipt">
    <section class="stack"><div><h3>${tr("Agenda y billetes")}</h3>
    <p>${tr("Incluye los horarios, conexiones y preparativos que puedes consultar, además de los billetes que selecciones.")}</p></div>
    ${docs.length ? `<fieldset><legend>${tr("Billetes")}</legend>${docs.map(b =>
      `<label class="check"><input type="checkbox" name="doc" value="${esc(b.id)}">${esc(b.label)}</label>`
    ).join("")}<p class="metadata" role="status" data-ticket-count></p></fieldset>
    <p class="metadata">${tr("Los billetes elegidos pueden incluir datos personales.")}</p>` : ""}
    <div><p>${tr("En Archivos de iPhone, descomprime la carpeta ZIP y abre {page} antes de salir.", { page: "<b>" + tr("viaje.html") + "</b>" })}</p>
    <p class="metadata">${tr("Si cambia un horario, descarga una copia nueva.")}</p></div>
    <div><button type="submit" class="primary">${tr("Guardar agenda y billetes (ZIP)")}</button></div></section>
    <details class="offline-options"><summary>${tr("Opciones de la copia y otros formatos")}</summary>
    <p>${tr("Los avisos de cambios cubren la agenda, los billetes y los preparativos. Si modificas los extras, descarga otra copia.")}</p>
    ${trip.bookings.some(b => b.canPropose) ? '<label class="check tall"><input type="checkbox" name="schedule" value="1">' + tr("Preparar cambios de horario en la copia HTML") + "</label>" : ""}
    ${trip.bookings.some(b => b.private?.pickupInstructions || b.private?.returnInstructions)
      ? '<label class="check tall"><input type="checkbox" name="instructions" value="1">' + tr("Incluir instrucciones privadas de recogida y devolución en el HTML") + '</label>' : ""}
    <label class="check tall"><input type="checkbox" name="guide" value="1">${tr("Incluir la guía de visados y derechos en Filipinas en el HTML")}</label>
    <label class="tall">${tr("Ideas para la copia HTML")}<select name="ideas">${sharingOptions(false)}</select></label>
    <label class="tall">${tr("Notas del viaje que incluir")}<select name="notes">${sharingOptions(false)}</select></label>
    ${trip.costs?.entries.length ? '<label class="tall">' + tr("Costes que incluir") + '<select name="costs">' + sharingOptions(true) + "</select></label>" : ""}
    <label class="check tall"><input type="checkbox" name="map" value="1">${tr("Incluir coordenadas y el mapa de la copia HTML")}</label>
    <p>${tr("El ZIP con JSON contiene los cambios, ideas, preparativos y datos privados de reserva a los que tienes acceso. Las opciones de ideas y edición de horario se aplican a la copia HTML.")}</p>
    <div class="actions"><button type="submit" formaction="${esc(route("/offline"))}">${tr("Descargar copia HTML")}</button>
    <button type="submit" formaction="${esc(route("/export.zip"))}">${tr("Descargar ZIP con JSON")}</button></div>
    </details></form>
    <form method="get" class="offline-pdf" action="${esc(route("/itinerary.pdf"))}">
    <fieldset><legend>${tr("Itinerario en PDF")}</legend>
    <p>${tr("Guarda el resumen de horarios para leer o imprimir.")}</p>
    <label>${tr("Reservas que incluir")}<select name="scope"><option value="group">${tr("Todo el grupo")}</option><option value="mine">${tr("Para mí, con mis conexiones")}</option></select></label>
    <label class="check tall"><input type="checkbox" name="private" value="1">${tr("Incluir datos privados (localizadores, notas y detalles de mis reservas)")}</label>
    <button type="submit">${tr("Descargar itinerario PDF")}</button></fieldset></form>`,
  );
  const form = dialog.querySelector(".offline-form");
  form.addEventListener("submit", event => trackCopy(form, docs, event.submitter));
  const count = form.querySelector("[data-ticket-count]");
  if (count) {
    const summary = () => {
      const n = form.querySelectorAll('[name="doc"]:checked').length;
      count.textContent = tr("Billetes seleccionados · {n} de {total}", { n, total: docs.length });
    };
    form.addEventListener("change", event => { if (event.target.name === "doc") summary(); });
    summary();
  }
}
async function runAction(action, id, trigger) {
  const back = dialog.open && dialog.querySelector("[data-batch-back]")?.returnToFile;
  switch (action) {
    case "booking-document":
      return documentDialog(id, trigger);
    case "wallet": {
      const previous = dialog.querySelector("header");
      const state = await api(route("/bookings/" + encodeURIComponent(id) + "/wallet"));
      if (previous?.isConnected && dialog.open) renderWallet(id, state);
      break;
    }
    case "wallet-boarding": {
      const previous = dialog.querySelector("header");
      const data = await api(route("/bookings/" + encodeURIComponent(id) + "/wallet/boarding"));
      if (previous?.isConnected && dialog.open) modal(tr("Datos de mi pase"), boardingDetails(data) +
        button("wallet", tr("Volver a mi cartera"), "", id));
      break;
    }
    case "wallet-google": {
      const previous = dialog.querySelector("header");
      const { url } = await api(route("/bookings/" + encodeURIComponent(id) + "/wallet/google"));
      if (previous?.isConnected && dialog.open) location.assign(url);
      break;
    }
    case "wallet-remove-apple":
    case "wallet-remove-google": {
      const kind = action.endsWith("apple") ? "apple" : "google";
      const version = Number(dialog.querySelector('[name="version"]').value);
      modal(tr("Quitar pase"), form("wallet-remove", walletFields(id, version, kind) +
        "<p>" + (kind === "apple" ? tr("Se quitará de tu cartera de TripPanel el archivo .pkpass de esta reserva.")
          : tr("Se quitará de tu cartera de TripPanel el enlace de Google de esta reserva.")) +
        "</p>", tr("Confirmar retirada")) + button("wallet", tr("Volver a mi cartera"), "", id));
      break;
    }
    case "close":
      dialog.close();
      break;
    case "login":
      await enterAccount();
      break;
    case "logout":
      await api("/api/auth/logout", {});
      if (viewSession) accountChannel?.postMessage({ logout: viewSession });
      leaveAccount();
      break;
    case "demo":
      if (accountMode && !signedIn) {
        location.assign("/demo");
        break;
      }
      await loadTrip((await api("/api/demo", {})).id);
      break;
    case "new-trip":
      if (accountMode && !signedIn) {
        await enterAccount(true);
        break;
      }
      newTrip();
      break;
    case "duplicate-trip":
      return dialogStep(() => modal(tr("Duplicar viaje"), form("duplicate-trip",
        `<input type="hidden" name="request" value="${crypto.randomUUID()}">` +
        control("title", tr("Nombre del nuevo viaje"), "text", trip.title.slice(0, 149) + " · " + tr("copia"), true) +
        control("date", tr("Fecha de inicio"), "date", trip.date, true) +
        '<fieldset class="full"><legend>' + tr("Qué quieres llevar al nuevo viaje") + "</legend>" +
        '<label class="check"><input type="checkbox" name="sections" value="itinerary" checked>' + tr("Itinerario por confirmar") + "</label>" +
        '<label class="check"><input type="checkbox" name="sections" value="ideas" checked>' + tr("Ideas visibles") + "</label>" +
        '<label class="check"><input type="checkbox" name="sections" value="checklist" checked>' + tr("Tareas y equipaje visibles") + "</label>" +
        '<label class="check"><input type="checkbox" name="sections" value="notes">' + tr("Notas visibles") + "</label></fieldset>" +
        '<p class="full">' + tr("Las fechas se ajustan al nuevo inicio. Empezarás como único viajero. Los billetes, localizadores y costes pertenecen al viaje original.") + "</p>",
        tr("Crear copia"))), tr("Volver a los datos del viaje"), trigger);
    case "confirm-planned":
      addBooking(null, trip.planned.find(p => p.id === id), id);
      break;
    case "discard-planned":
      modal(tr("Quitar del plan"), form("discard-planned", `<input type="hidden" name="id" value="${esc(id)}"><p>${esc(titleOf(trip.planned.find(p => p.id === id)))}</p>`, tr("Quitar tramo previsto")));
      break;
    case "templates":
      return templatesDialog();
    case "save-template":
      return saveTemplateDialog();
    case "view-template":
      return templateDialog(id);
    case "remove-template":
      modal(tr("Eliminar plantilla"), form("remove-template", `<input type="hidden" name="id" value="${esc(id)}"><p>${tr("Las tareas que ya añadiste a un viaje seguirán allí.")}</p>`, tr("Eliminar plantilla")));
      break;
    case "airport":
      if (airportMode && history.state?.fromToday) return history.back();
      airportMode = !airportMode;
      if (airportMode) history.pushState({ fromToday: true }, "", tripUrl(trip.id, "Hoy"));
      render();
      app.querySelector('[data-action="airport"]')?.focus({ preventScroll: true });
      window.scrollTo(0, 0);
      break;
    case "tab":
      if (tab !== id) history.pushState(null, "", tripUrl(trip.id, id));
      tab = id;
      renderKeepingFocus(trigger);
      window.scrollTo(0, 0);
      break;
    case "plan-mode":
      planMode = id;
      if (id === "checklist" || id === "planned") {
        streetMode = false;
        TripStreets.close();
      }
      resetMap();
      renderKeepingFocus(trigger);
      break;
    case "day-route":
      return dayRouteDialog();
    case "toggle-map":
      mapOpen = !mapOpen;
      render();
      if (mapOpen) {
        document.querySelector(".map-panel")?.scrollIntoView({
          block: "start",
        });
      }
      break;
    case "street-toggle":
      streetMode = !streetMode;
      render();
      break;
    case "focus-stop":
      if (streetMode) {
        TripStreets.focus(id);
        break;
      }
      focusStop = id;
      mapZoom = 3;
      await drawMap();
      break;
    case "fit-map":
      if (streetMode) {
        TripStreets.fit();
        break;
      }
      resetMap();
      await drawMap();
      break;
    case "zoom-map":
      mapZoom = Math.min(64, Math.max(.25, mapZoom * (id === "in" ? 2 : .5)));
      await drawMap();
      break;
    case "estimate":
      estimateDialog(id);
      break;
    case "driving-preview":
      await previewDriving();
      break;
    case "use-driving": {
      const { elements } = dialog.querySelector('form[data-form="estimate"]');
      elements.minimum.value = elements.maximum.value = id;
      elements.source.value = "osrm";
      elements.maximum.focus();
      break;
    }
    case "clear-estimate": {
      const form = dialog.querySelector('form[data-form="estimate"]');
      const fields = Object.fromEntries(new FormData(form));
      await api(route("/connection-estimate"), {
        arriving: fields.arriving,
        departing: fields.departing,
        version: Number(fields.version),
        clear: true,
      });
      await refresh();
      dialog.close();
      break;
    }
    case "edit-place":
      placeDialog(id);
      break;
    case "new-check":
      checklistDialog(id);
      break;
    case "notes-page":
      return notesDialog(id, notesDay);
    case "notes-day":
      return notesDialog("", id);
    case "all-notes":
      return notesDialog();
    case "view-note":
      return viewNote(id);
    case "new-note":
      return noteEditor();
    case "edit-note":
      return viewNote(id, true);
    case "remove-note":
      return confirmNoteRemoval(id);
    case "import-note":
      return modal(tr("Importar nota editada"), form("note-import",
        '<label class="full">' + tr("Archivo de la nota editada sin conexión") + '<input type="file" name="file" accept=".json,application/json" required></label>',
        tr("Revisar texto")));
    case "import-idea":
      return modal(tr("Importar idea editada"), form("idea-import",
        '<label class="full">' + tr("Archivo de la idea sin conexión") + '<input type="file" name="file" accept=".json,application/json" required></label>',
        tr("Revisar idea")));
    case "costs":
      await refresh();
      return costList(id);
    case "new-cost":
      return costEditor(null, id === "shared");
    case "edit-cost": {
      const item = trip.costs.entries.find((entry) => entry.id === id);
      return costEditor(item, item.shared);
    }
    case "remove-cost": {
      const item = trip.costs.entries.find((entry) => entry.id === id);
      const version = Number(dialog.querySelector('[name="version"]').value);
      await api(route("/costs/" + id + "/remove"), { version });
      await refresh();
      return costList(item.shared ? "shared" : "personal");
    }
    case "edit-check": {
      const item = trip.checklist.find((i) => i.id === id);
      checklistDialog(item.kind, item);
      break;
    }
    case "remove-check": {
      const version = Number(dialog.querySelector('[name="version"]').value);
      await api(route("/checklist/" + id + "/remove"), { version });
      await refresh();
      dialog.close();
      break;
    }
    case "import-check":
      return importChecklistDialog();
    case "apply-checks":
      return applyChecklist();
    case "edit-idea":
      ideaDialog(id);
      break;
    case "remove-idea": {
      const idea = trip.ideas.find((i) => i.id === id);
      await api(route("/ideas/" + id + "/remove"), { version: idea.version });
      await refresh();
      dialog.close();
      break;
    }
    case "filter":
      resetMap();
      mine = id === "mine";
      renderKeepingFocus(trigger);
      break;
    case "duplicate-detail":
      return dialogStep(() => detail(id), tr("Volver a la comparación"), trigger);
    case "detail":
      detail(id);
      break;
    case "directory-leg":
      directoryDetail(id, dialog.querySelector("[data-directory-trail]").directoryTrail);
      break;
    case "all-days":
      planDay = "";
      resetMap();
      renderKeepingFocus(trigger);
      break;
    case "flight-history":
      return openFlightHistory();
    case "directory":
      bookingDirectory();
      break;
    case "directory-detail":
      directoryDetail(id);
      break;
    case "mail":
      return mailDialog();
    case "imap":
      return changeImap();
    case "imap-start":
    case "imap-stop":
      return changeImap({ action: "automatic", id, enabled: action === "imap-start" });
    case "imap-sync":
      return changeImap({ action: "sync", id });
    case "imap-disconnect":
      modal(tr("Desconectar carpeta"), "<p>" + tr("Se eliminará la contraseña guardada. Los correos ya importados seguirán en tu bandeja de TripPanel.") + "</p>" +
        button("imap-confirm-disconnect", tr("Confirmar desconexión"), "", id) + button("imap", tr("Volver a la carpeta")));
      return;
    case "imap-confirm-disconnect":
      return changeImap({ action: "disconnect", id });
    case "mail-rule":
      return mailRuleDialog(id);
    case "mail-receipt":
      await mailReceiptDialog(id);
      if (back) batchBack(back);
      break;
    case "mail-enable":
    case "mail-revoke":
      await api(route("/mail/address"), { enabled: action === "mail-enable" });
      return mailDialog();
    case "mail-discard":
      await api(route("/mail/" + id + "/discard"), {});
      await refresh();
      return back ? back() : mailDialog();
    case "bulk-import":
      return openBatchImports();
    case "booking-import":
      return dialogStep(bookingImport, tr("Volver al alta manual"), trigger);
    case "pending-page":
      return pendingPage(Number(id));
    case "paste":
      return dialogStep(() => modal(tr("Pegar texto o enlace"), form("paste",
        '<label class="full">' + tr("Texto de la reserva") + '<textarea name="text" maxlength="24000" rows="6"></textarea></label>' +
        control("url", tr("Enlace de la reserva"), "url", "", false, 'maxlength="2048"') +
        '<p class="muted full">' + tr("Pega una confirmación, un enlace o ambos. Si solo tienes el enlace, podrás completar los horarios al revisar.") + "</p>",
        tr("Preparar borrador"))), tr("Volver a la importación"), trigger);
    case "pasted-source": {
      const trigger = dialog.querySelector('[data-action="pasted-source"]');
      const source = await api(route("/bookings/" + id + "/source"));
      if (trigger?.isConnected && dialog.open) trigger.outerHTML =
        `<section class="evidence"><h3>${tr("Aportación original")}</h3>${source.text ? "<pre>" + esc(source.text) + "</pre>" : ""}${reservationLink(source.url, tr("Consultar enlace original"))}</section>`;
      break;
    }
    case "review-paste":
    case "review-import":
      {
        const source = trigger.closest("#dialog-body");
        const draft = await api(route((action === "review-paste" ? "/pastes/" : "/imports/") + id));
        const open = () => draft.booking ? detail(draft.booking) : addBooking(draft);
        if (source && trigger.isConnected) dialogStep(open, tr("Volver a la revisión de archivos"), trigger);
        else if (!source && trigger.isConnected) open();
      }
      break;
    case "discard-paste":
    case "discard-import":
      await api(route((action === "discard-paste" ? "/pastes/" : "/imports/") + id + "/discard"), {});
      finishReviewForm(trigger.form);
      await refresh();
      if (back) return back();
      dialog.close();
      break;
    case "fill-gap": {
      const g = trip.gaps[Number(id)];
      if (!g) return;
      const fields = g.kind === "lodging"
        ? { kind: "stay", date: g.start, checkOutDate: g.end }
        : { kind: "transfer", date: g.end, from: g.from, to: g.to };
      addBooking(null, {
        ...fields,
        travelers: mine ? [trip.me] : g.travelers,
      });
      break;
    }
    case "add":
      addBooking();
      break;
    case "ticket-times":
      ticketTimesDialog(trigger);
      break;
    case "propose":
      return ReservationReview.edit(id, trigger);
    case "cancel-booking":
      return ReservationReview.edit(id, trigger, true);
    case "review-cancellation":
      return ReservationReview.confirm(id);
    case "resolve-conflict":
      await api(route(`/changes/${id}/decline`), {});
      await refresh();
      feedback(tr("Discrepancia cerrada. Se conserva la reserva."));
      break;
    case "decline":
      await api(route(`/changes/${id}/decline`), {});
      await refresh();
      feedback(tr("Propuesta rechazada. Se conserva la reserva."));
      break;
    case "import-schedule":
      return modal(tr("Importar horario"), form("schedule-import",
        '<label>' + tr("Archivo del horario sin conexión") + '<input name="file" type="file" accept=".json,application/json" required></label>',
        tr("Comparar horarios")));
    case "approve": {
      const result = await api(route(`/changes/${id}/approve`), {});
      await refresh();
      feedback(result.status === "review" ? tr("Revisa el aviso actualizado en Cambios. La reserva conserva su horario.") : tr("Cambio confirmado."));
      break;
    }
    case "replay":
      await api(route(`/replay/${id}`), {});
      await refresh();
      break;
    case "device-push":
      return pushDialog();
    case "renew-push-key":
      await deviceSettings.subscription.unsubscribe();
      return pushDialog();
    case "disable-push":
      return disablePush();
    case "emails":
      return notificationDialog();
    case "disable-emails":
      await api(route("/notifications"), { action: "disable" });
      dialog.close();
      feedback(tr("Avisos desactivados."));
      break;
    case "resend-email": {
      const p = await api(route("/notifications"));
      await api(route("/notifications"), {
        action: "subscribe",
        address: p.address,
        lead: p.lead,
        kinds: p.kinds,
        changes: p.changes,
      });
      return notificationDialog();
    }
    case "assistant":
      await assistantsCenter(true);
      break;
    case "assistants":
      await assistantsCenter(false);
      break;
    case "reconnect-oauth": {
      const setup = dialog.querySelector(".oauth-setup");
      const target = setup.querySelector("[data-link]") || setup.querySelector("summary");
      if (target.tagName === "SUMMARY") target.closest("details").open = true;
      target.focus({ preventScroll: true });
      setup.scrollIntoView({ block: "center" });
      break;
    }
    case "revoke-assistant":
    case "revoke-account-assistant":
      await updateConnections(dialog.querySelector(".assistant-center"), id);
      break;
    case "share":
      shareDialog();
      break;
    case "copy-link":
      await copyDialogLink(id);
      break;
    case "trip-settings":
      tripSettings();
      break;
    case "trip-delete-review":
      return dialogStep(() => modal(tr("Borrar el viaje"),
        "<p>" + tr("Se borra para todas las personas del viaje, con sus reservas, documentos, ideas, notas, costes y avisos. No se puede deshacer.") + "</p>" + form(
          "trip-delete",
          control("title", tr("Escribe «{title}» para confirmar", { title: trip.title }), "text", "", true, 'autocomplete="off"'),
          tr("Borrar viaje"),
        )), tr("Volver a los datos del viaje"), trigger);
    case "share-create":
    case "share-revoke":
      await api(route("/share"), { revoke: action === "share-revoke" });
      await refresh();
      shareDialog();
      break;
    case "invite":
      inviteDialog();
      break;
    case "offline":
      offlineDialog();
      break;
  }
}
async function asBase64(file) {
  if (file.size > 4 * 1024 * 1024) {
    throw new Error(tr("El archivo debe ocupar como máximo 4 MiB."));
  }
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error(tr("No se pudo leer el archivo.")));
    reader.readAsDataURL(file);
  });
  return url.split(",")[1];
}
async function submitForm(formElement) {
  const fields = new FormData(formElement), data = Object.fromEntries(fields);
  const back = dialog.querySelector("[data-batch-back]")?.returnToFile;
  switch (formElement.dataset.form) {
    case "booking-document":
      return submitDocument(formElement, fields);
    case "wallet-save":
    case "wallet-remove": {
      const path = route("/bookings/" + encodeURIComponent(data.id) + "/wallet");
      const value = formElement.dataset.form === "wallet-remove" ? null :
        data.kind === "apple" ? await asBase64(data.pass) : data.url.trim();
      const state = await api(path, { version: Number(data.version), kind: data.kind, value });
      if (formElement.isConnected && dialog.open) renderWallet(data.id, state);
      return;
    }
    case "note-save":
      await api(route("/notes/" + data.id), { title: data.title, day: data.day, body: data.body,
        version: Number(data.version), shared: fields.has("shared") });
      return viewNote(data.id);
    case "note-remove":
      await api(route("/notes/" + data.id + "/remove"), { version: Number(data.version) });
      return notesDialog("", notesDay);
    case "note-import":
      return reviewNoteFile(data.file);
    case "idea-import":
      return importIdeaFile(data.file);
    case "idea-apply": {
      const { patch, version } = formElement.ideaReview;
      try {
        await api(route("/ideas/apply"), { patch, reviewVersion: version, choices: data });
      } catch (error) {
        if (error.status === 409) return reviewIdeaChanges(patch);
        throw error;
      }
      planDay = "";
      await refresh();
      break;
    }
    case "note-apply": {
      const version = Number(data.version);
      try {
        await api(route("/notes/" + data.id + "/text"), { version, body: data.body });
      } catch (error) {
        if (error.status === 409) return reviewNoteText({ id: data.id, version, body: data.body });
        throw error;
      }
      return viewNote(data.id);
    }
    case "cost":
      return saveCost(data, fields.has("shared"));
    case "checklist":
      await saveChecklist(data);
      break;
    case "checklist-import":
      return reviewChecklist(data.file);
    case "device-push":
      return savePush(fields);
    case "email-subscribe":
    case "email-prefs":
      await api(route("/notifications"), {
        action: formElement.dataset.form === "email-prefs"
          ? "preferences"
          : "subscribe",
        address: data.address,
        lead: Number(data.lead),
        kinds: fields.getAll("kinds"),
        changes: fields.has("changes"),
      });
      return notificationDialog();
    case "verify-email":
      await api(route("/notifications"), {
        action: "confirm",
        code: data.code,
      });
      return notificationDialog();
    case "estimate":
      await api(route("/connection-estimate"), {
        arriving: data.arriving,
        departing: data.departing,
        version: Number(data.version),
        minimum: Number(data.minimum),
        maximum: Number(data.maximum),
        source: data.source,
      });
      await refresh();
      break;
    case "place": {
      const [id, slot] = data.key.split("/");
      await api(route("/bookings/" + id + "/place"), {
        slot,
        version: Number(data.version),
        ...parseCoordinates(data),
      });
      await refresh();
      break;
    }
    case "idea":
      await api(route("/ideas/" + data.id), {
        name: data.name,
        day: data.day,
        note: data.note,
        shared: fields.has("shared"),
        version: Number(data.version),
        ...parseCoordinates(data),
      });
      if (planDay) planDay = data.day;
      await refresh();
      break;
    case "imap-connect":
      try {
        return await changeImap({ action: "connect", username: data.username, password: data.password,
          folder: data.folder, automatic: fields.has("automatic") });
      } finally {
        formElement.elements.password.value = "";
      }
    case "mail-upload": {
      const r = await api(route("/mail/import"), {
        file: await asBase64(data.file),
        alert: data.alert || null,
      });
      await refresh();
      return mailReceiptDialog(r.id);
    }
    case "mail-draft":
      addBooking(
        await api(
          route(
            `/mail/${data.id}/draft?file=${
              encodeURIComponent(data.fileIndex || "")
            }`,
          ),
        ), back ? { travelers: [] } : {},
      );
      if (back) batchBack(back);
      return;
    case "mail-link":
      await api(route("/mail/" + data.id + "/link"), { booking: data.booking });
      await refresh();
      await mailReceiptDialog(data.id);
      if (back) batchBack(back);
      return;
    case "mail-rule":
      await api(route("/mail-rule/" + data.id), { sender: data.sender });
      detail(data.id);
      feedback(tr("Regla guardada."));
      return;
    case "credential":
    case "account-credential": {
      if (!fields.has("scopes")) {
        formElement.querySelector("[data-permissions-error]").textContent = tr("Selecciona al menos un permiso.");
        formElement.querySelector('input[name="scopes"]:enabled').focus();
        return;
      }
      const issued = await api(formElement.dataset.form === "credential" ? route("/credentials") : "/api/credentials", {
        label: data.label,
        scopes: fields.getAll("scopes"),
      });
      // With Account the credential is created on return, after confirming the access there.
      if (issued.url) location.assign(issued.url);
      else connectDialog(issued.token);
      return;
    }
    case "trip":
      await loadTrip((await api("/api/trips", data)).id);
      break;
    case "trip-settings": {
      const saved = await api(route("/settings"), data);
      trips = trips.map((t) => t.id === trip.id ? { ...t, title: saved.title } : t);
      await refresh();
      break;
    }
    case "trip-delete": {
      const gone = trip.id;
      await api(route("/delete"), data);
      ++loadGeneration;
      trips = trips.filter((t) => t.id !== gone);
      trip = null;
      resetPlanner();
      history.replaceState(null, "", "/");
      document.title = "TripPanel";
      render();
      feedback(tr("Viaje borrado."));

      break;
    }
    case "duplicate-trip": {
      const result = await api(route("/duplicate/" + data.request), {...data, sections: fields.getAll("sections")});
      await loadTrip(result.id, "Viaje");
      if (trip.planned.length) planMode = "planned";
      else if (trip.ideas.length) planMode = "ideas";
      else if (trip.checklist.length) planMode = "checklist";
      else if (fields.getAll("sections").includes("notes")) return notesDialog();
      render();
      break;
    }
    case "discard-planned":
      await api(route("/planned/" + data.id + "/discard"), {});
      await refresh();
      break;
    case "save-template":
      await api(route("/checklist-templates/" + data.id), { name: data.name, items: fields.getAll("items") });
      return templatesDialog();
    case "apply-template":
      await api(route("/checklist-templates/" + data.id + "/apply"), {});
      mine = false;
      planDay = "";
      await refresh();
      break;
    case "remove-template":
      await api(route("/checklist-templates/" + data.id + "/remove"), {});
      return templatesDialog();
    case "booking-import": {
      const files = fields.getAll("files");
      const file = files[0];
      const kind = files.length === 1 && fileImportKind(file);
      if (files.length !== 1 || kind === "mail") return openBatchImports(files);
      if (!kind) throw new Error(tr("Formato no admitido."));
      if (kind === "document") {
        const draft = await api(route("/imports"), { file: await asBase64(file) });
        return reviewCapturedBooking(formElement, draft);
      }
      if (!file?.size || file.size > 512 * 1024) throw new Error(tr("Elige un archivo de hasta 512 KiB."));
      let text;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      } catch {
        throw new Error(tr("Guarda el archivo con codificación UTF-8."));
      }
      const format = file.name.split(".").at(-1).toLowerCase();
      const receipt = await api(route("/migrations"), { format, text });
      if (!formElement.isConnected || !dialog.open) return;
      tab = "Cambios";
      await refresh();
      const states = { new: tr("Borrador preparado"), pending: tr("Ya pendiente"), existing: tr("Ya en el viaje"),
        saved: tr("Ya guardada"), changed: tr("La fuente ha cambiado. Se conserva la aportación anterior.") };
      if (!formElement.isConnected || !dialog.open) return;
      dialogStep(() => modal(tr("Resultado de la importación"), '<ul>' + receipt.entries.map(row => {
        const archived = trip.cancelled?.some(b => b.id === row.booking);
        const action = row.booking ? button("detail", archived ? tr("Ver historial") : tr("Ver reserva"), "", row.booking)
          : row.id ? button("review-paste", tr("Revisar"), "", row.id) : "";
        const state = archived || row.state === "cancelled" ? tr("Cancelada en TripPanel") : states[row.state];
        return `<li><strong>${esc(row.label)}</strong><p>${esc(row.error || state)}</p>${action}</li>`;
      }).join("") + "</ul>"), tr("Volver a la importación"), formElement.querySelector("button.primary"));
      return;
    }
    case "paste":
      return reviewCapturedBooking(formElement, await api(route("/pastes"), data));
    case "ticket-times": {
      const submitted = JSON.stringify(data);
      const result = await api(route("/ticket-times"), data);
      if (formElement.isConnected && dialog.open &&
          submitted === JSON.stringify(Object.fromEntries(new FormData(formElement)))) {
        formElement.applyTicketTimes(result);
      }
      return;
    }
    case "booking":
      data.travelers = fields.getAll("travelers");
      collectLinks(data);
      {
        const legs = additionalLegs(formElement);
        if (legs.length) data.additionalLegs = legs;
        if (!data.planned && !data.mail && !data.paste && !data.draft) {
          formElement.dataset.bookingRequest ||= Array.from(crypto.getRandomValues(new Uint8Array(16)),
            value => value.toString(16).padStart(2, "0")).join("");
          data.requestId = formElement.dataset.bookingRequest;
        }
      }
      if (data.partySize) data.partySize = Number(data.partySize);
      else delete data.partySize;
      if (data.file?.size) data.pdf = await asBase64(data.file);
      delete data.file;
      if (formElement.confirmDistinct) data.confirmDistinct = formElement.confirmDistinct;
      try {
        const path = data.planned ? "/planned/" + data.planned + "/confirm" : data.mail
          ? "/mail/" + data.mail + "/confirm"
          : data.paste
          ? "/pastes/" + data.paste + "/confirm"
          : data.draft
          ? "/imports/" + data.draft + "/confirm"
          : "/bookings";
        await api(route(path), data);
      } catch (error) {
        if (error.status === 409 && error.review) return ReservationReview.duplicates(formElement, error, data);
        throw error;
      }
      finishReviewForm(formElement);
      if (!formElement.isConnected || !dialog.open) return;
      if (!back) {
        tab = "Viaje";
        if (data.planned) {
          planMode = "bookings";
          planDay = data.date;
        }
        mine = false;
      }
      try {
        await refresh();
      } catch {
        if (formElement.isConnected && dialog.open) dialog.close();
        feedback(tr("Reserva guardada. La agenda se actualizará cuando recupere la conexión."));
        return;
      }
      if (!formElement.isConnected || !dialog.open) return;
      feedback(tr("Reserva guardada"));
      if (back) return back();
      break;
    case "schedule-import": {
      const file = data.file;
      if (!file?.size || file.size > 12 * 1024) throw new Error(tr("Selecciona un archivo de horario de hasta 12 KiB."));
      let patch;
      try { patch = JSON.parse(await file.text()); } catch { throw new Error(tr("El archivo de horario debe ser JSON.")); }
      if (!trip || patch?.format !== "trippanel-schedule-v1" || patch.trip !== trip.id || patch.member !== trip.me) {
        throw new Error(tr("Selecciona un horario de este viaje y perfil."));
      }
      return reviewSchedule(patch);
    }
    case "schedule-submit": {
      const { patch, version } = formElement.scheduleReview;
      let result;
      try {
        result = await api(route("/proposals/submit"), { patch, reviewVersion: version, choices: data });
      } catch (error) {
        if (error.status === 409) return reviewSchedule(patch);
        throw error;
      }
      await refresh();
      feedback(result.status === "pending" ? tr("Propuesta pendiente de aprobación.") :
        result.status === "applied" ? tr("Esta propuesta ya está aprobada.") : tr("Se conserva el horario del viaje."));
      break;
    }
    case "booking-change":
      return ReservationReview.submit(formElement, data);
    case "confirm-cancellation":
      await api(route(`/changes/${data.id}/approve`), { confirmBooking: data.booking });
      if (!formElement.isConnected || !dialog.open) return;
      try {
        await refresh();
        feedback(tr("Cancelada en TripPanel"));
      } catch {
        feedback(tr("Cancelación confirmada. Actualiza la agenda cuando recuperes la conexión."));
      }
      break;
    case "invite": {
      const { token } = await api(route("/invite"), data);
      await refresh();
      modal(
        tr("Invitación de un solo uso"),
        `<p>${tr("Entrega este enlace a la persona invitada. Podrá canjearlo en su propio navegador.")}</p>
        ${copyLinkField(tr("Invitación"), tr("Copiar invitación"), "invite", location.origin + "/#invite=" + token)}
        <p class="metadata" role="status" data-copy-status></p>
        ${button("share", tr("Volver a compartir"), "text-btn")}`,
      );
      return;
    }
  }
  dialog.close();
}
document.querySelector(`.languages a[hreflang="${TripI18n.lang}"]`)?.setAttribute("aria-current", "true");
document.addEventListener("click", (event) => {
  if (!navigator.onLine && event.target.closest('a[href*="/documents/"]')) {
    event.preventDefault();
    showError(new Error(tr("Sin conexión. Abre el billete de tu copia descargada en Archivos.")));
    return;
  }
  const link = event.target.closest("a.language[hreflang]");
  if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  location.assign(languageUrl(link.hreflang));
});
document.addEventListener("click", async (event) => {
  const el = event.target.closest("button[data-action]");
  if (!el) return;
  if (!dialog.open) dialogOrigin = el.closest(".trip-menu")?.querySelector("summary") || el;
  el.disabled = true;
  try {
    await runAction(el.dataset.action, el.dataset.id, el);
  } catch (error) {
    showError(error);
  } finally {
    el.disabled = false;
    if (!dialog.open && dialogOrigin === el) dialogOrigin = null;
  }
});
document.addEventListener("submit", async (event) => {
  const el = event.target;
  if (!navigator.onLine && el.matches(".offline-form, .offline-pdf")) {
    event.preventDefault();
    showError(new Error(tr("Abre la copia que descargaste en Archivos. Para guardar una copia nueva necesitas conexión.")));
    return;
  }
  if (!el.dataset.form) return;
  event.preventDefault();
  if (el.dataset.form === "booking" && !validateBooking(el)) return;
  const submit = el.querySelector('button:not([type="button"])');
  submit.disabled = true;
  const caption = submit.textContent;
  if (el.dataset.form === "booking-import") submit.textContent = tr("Preparando archivos");
  try {
    await submitForm(el);
  } catch (error) {
    showError(error);
  } finally {
    submit.disabled = false;
    submit.textContent = caption;
  }
});
document.addEventListener("change", async (event) => {
  const el = event.target;
  if (el.dataset.ideaVote) {
    el.disabled = true;
    try {
      await api(route("/ideas/" + el.dataset.ideaVote + "/vote"), {
        choice: el.value || null, previous: el.dataset.previous || null, version: Number(el.dataset.version),
      });
      await refresh();
      feedback(el.value ? tr("Voto guardado.") : tr("Voto retirado."));

    } catch (error) {
      el.value = el.dataset.previous;
      await syncVisibleTrip();
      showError(error);
    } finally {
      el.disabled = false;
    }
    return;
  }
  if (el.dataset.checkId) {
    el.disabled = true;
    try {
      await api(route("/checklist/" + el.dataset.checkId + "/status"), { done: el.checked, version: Number(el.dataset.version) });
      await refresh();
    } catch (error) {
      el.checked = !el.checked;
      await syncVisibleTrip();
      showError(error);
    } finally {
      el.disabled = false;
    }
    return;
  }
  if (el.id === "plan-day") {
    planDay = el.value;
    resetMap();
    renderKeepingFocus(el);
  }
  if (el.name === "member") {
    const section = document.querySelector("#new-person");
    section.hidden = Boolean(el.value);
    section.querySelector("input").required = !el.value;
  }
  if (el.id === "trip-select") {
    try {
      if (!el.value) location.assign(tripsUrl);
      else if (!trip) location.assign(tripUrl(el.value, "Hoy"));
      else await loadTrip(el.value);
    } catch (error) {
      showError(error);
    }
  }
});
function tabFromUrl(view) {
  return view === "cambios" ? "Cambios" : view === "viaje" ? "Viaje" : "Hoy";
}
window.addEventListener("popstate", ({ state }) => {
  const query = new URLSearchParams(location.search);
  if (trip?.id !== query.get("viaje")) {
    location.reload();
    return;
  }
  const wasAirport = airportMode;
  airportMode = query.get("vista") === "aeropuerto";
  tab = tabFromUrl(query.get("vista"));
  restoreAgenda(state);
  resetMap();
  renderKeepingFocus();
  if (wasAirport !== airportMode) app.querySelector('[data-action="airport"]')?.focus({ preventScroll: true });
});
async function start() {
  const bootstrap = await api("/api/session", {});
  trips = bootstrap.trips;
  accountMode = bootstrap.mode === "account";
  signedIn = bootstrap.authenticated;
  viewSession = bootstrap.viewSession || null;
  accountUrl = bootstrap.accountUrl;
  const landing = new URL(location.href);
  const create = landing.searchParams.get("crear") === "1";
  const sso = landing.searchParams.get("sso") === "1";
  if (sso) {
    landing.searchParams.delete("sso");
    history.replaceState(null, "", landing.pathname + landing.search + landing.hash);
  }
  if (accountMode && !signedIn) {
    render();
    if (create || sso) {
      try {
        await enterAccount(create);
      } catch (error) {
        showError(error);
      }
    }
    return;
  }
  if (create && !new URLSearchParams(location.hash.slice(1)).has("invite")) {
    history.replaceState(null, "", "/");
    render();
    newTrip();
    return;
  }
  const invite = new URLSearchParams(location.hash.slice(1)).get("invite");
  const requested = new URLSearchParams(location.search);
  const assistant = requested.get("asistente");
  if (assistant && !requested.has("viaje") && !invite) {
    // A credential for every trip returns to the start screen, where it was created.
    history.replaceState(null, "", "/");
    render();
    if (/^[\w-]+$/.test(assistant)) await collectAssistant("/api/credentials/" + assistant + "/token");
    return;
  }
  const list = requested.get("vista") === "mis-viajes";
  let id = requested.get("viaje") || (!list ? trips[0]?.id : null);
  if (invite) {
    try {
      id = (await api("/api/join", { token: invite })).id;
    } catch (error) {
      feedback(error.message);
    }
    history.replaceState(null, "", "/");
  }
  if (id && /^[\w-]+$/.test(id)) {
    try {
      const view = invite ? null : requested.get("vista");
      const state = view === "aeropuerto" ? { ...history.state, trip: id, airport: true } : history.state;
      await loadTrip(id, tabFromUrl(view), invite ? null : state);
      if (assistant && /^[\w-]+$/.test(assistant)) {
        await collectAssistant(route("/credentials/" + assistant + "/token"));
      }
      return;
    } catch (error) {
      feedback(error.message);
    }
  }
  render();
}
function refreshCachedToday() {
  if (!trip || tab !== "Hoy" || document.hidden || dialog.open) return;
  const clock = app.querySelector("[data-today-clock]");
  if (!clock) return;
  const stamp = localStamp();
  const previous = clock.dataset.todayClock;
  const count = app.querySelector("[data-countdown]");
  const instant = count?.dataset.instant ? Number(count.dataset.instant) : null;
  const now = clockSeconds();
  const completed = count && (instant === null ? count.dataset.countdown < stamp : instant < now);
  if (stamp < previous || stamp.slice(0, 10) !== previous.slice(0, 10) ||
      completed) {
    renderKeepingFocus();
    return;
  }
  clock.dataset.todayClock = stamp;
  clock.textContent = todayStatus(stamp);
  if (count) count.textContent = countdown(stamp, count.dataset.countdown, instant, now);
  const mark = app.querySelector("[data-now]");
  if (mark) mark.textContent = stamp.slice(11);
}
function renderKeepingFocus(active = document.activeElement) {
  if (!app.contains(active)) {
    render();
    return;
  }
  const { id, tagName } = active;
  const opened = active.closest("details[open]");
  const { action, id: actionId } = active.dataset;
  const href = active.getAttribute("href");
  const region = active.closest(".today-ticket") ? ".today-ticket" : null;
  const matches = () => Array.from(app.querySelectorAll("a[href], button, input, select, summary")).filter(el =>
    el.tagName === tagName && (region === null || el.closest(region)) &&
    (id ? el.id === id : action ? el.dataset.action === action && el.dataset.id === actionId
      : href ? el.getAttribute("href") === href : false),
  );
  const position = matches().indexOf(active);
  const x = window.scrollX, y = window.scrollY;
  render();
  const replacement = matches()[position] || app.querySelector(".tabs [aria-current]");
  const disclosure = replacement?.closest("details");
  if (disclosure && opened) disclosure.open = true;
  replacement?.focus({ preventScroll: true });
  if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y);
}
async function syncVisibleTrip(checkSession = false) {
  if (document.hidden) return;
  if (!navigator.onLine) {
    connectionWarning(tr("Sin conexión. El estado de los asistentes puede haber cambiado."));
    refreshCachedToday();
    return;
  }
  if (viewSession && (checkSession || dialog.open || !trip)) {
    const generation = loadGeneration;
    try {
      const session = await api("/api/session");
      if (session.viewSession !== viewSession) {
        leaveAccount();
        location.replace("/");
        return;
      }
    } catch {
      if (generation === loadGeneration) connectionWarning(tr("No se ha podido actualizar el estado de las conexiones."));
      if (trip && generation === loadGeneration) {
        syncFailed = true;
        refreshCachedToday();
      }
      return;
    }
  }
  const center = dialog.open && dialog.querySelector(".assistant-center");
  if (center) {
    return updateConnections(center);
  }
  if (!trip || dialog.open) return;
  const id = trip.id, generation = loadGeneration;
  try {
    const current = await api(`/api/trips/${id}?drafts=first`);
    if (generation !== loadGeneration || trip?.id !== id || dialog.open) return;
    const changed = JSON.stringify(current) !== JSON.stringify(trip);
    trip = current;
    lastSync = new Date();
    syncFailed = false;
    if (changed) renderKeepingFocus();
    else refreshCachedToday();
  } catch {
    if (generation === loadGeneration && trip?.id === id) {
      syncFailed = true;
      refreshCachedToday();
    }
  }
}
window.setInterval(syncVisibleTrip, 60000);
compactHeader.addEventListener("change", () => renderKeepingFocus());
toolsBar.addEventListener("click", (event) => {
  const menu = event.target.closest(".trip-menu-items")?.closest("details");
  if (menu && event.target.closest("button, a")) {
    menu.querySelector("summary").focus();
    menu.open = false;
  }
});
toolsBar.addEventListener("keydown", (event) => {
  const menu = event.target.closest(".trip-menu[open]");
  if (menu && event.key === "Escape") {
    event.preventDefault();
    menu.open = false;
    menu.querySelector("summary").focus();
  }
});
window.addEventListener("online", syncVisibleTrip);
window.addEventListener("offline", () => {
  connectionWarning(tr("Sin conexión. El estado de los asistentes puede haber cambiado."));
  refreshCachedToday();
});
dialog.addEventListener("close", () => {
  if (dialog.open) return;
  notesDay = "";
  keepReviewForm();
  refreshCachedToday();
  const target = dialogOrigin?.isConnected ? dialogOrigin : app.querySelector(".tabs [aria-current]");
  dialogOrigin = null;
  target?.focus({ preventScroll: true });
});
document.addEventListener("visibilitychange", () => syncVisibleTrip(true));
window.addEventListener("pageshow", (event) => {
  if (event.persisted) syncVisibleTrip(true);
});
start().catch((error) => {
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.textContent = error.message;
  const retry = document.createElement("button");
  retry.textContent = tr("Volver a intentar");
  retry.addEventListener("click", () => location.reload());
  app.replaceChildren(message, retry);
});
