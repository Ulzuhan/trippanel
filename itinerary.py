"""Agenda imprimible de un miembro, elaborada con su vista autorizada del viaje."""

from datetime import date, datetime
from html import escape
from itertools import groupby
from pathlib import Path
import subprocess
from zoneinfo import ZoneInfo

import i18n
import store
from document_work import document_slot


STYLES = Path(__file__).with_name("web") / "itinerary-print.css"
KINDS = {"flight": i18n.mark("Vuelo"), "ferry": i18n.mark("Ferry"), "train": i18n.mark("Tren"),
         "transfer": i18n.mark("Traslado"), "stay": i18n.mark("Alojamiento"), "cruise": i18n.mark("Crucero"),
         "car": i18n.mark("Coche de alquiler"), **store.VISITS}


def end_label(kind):
    if kind == "car":
        return i18n.t("Devolución")
    return i18n.t("Fin") if kind in store.VISITS else i18n.t("Llegada")


def title(b):
    return b.get("location") or f"{b['from']} → {b['to']}"


def hour(b):
    return b.get("depart") or b.get("checkIn") or ""


def boarding_points(b):
    return [f"{i18n.shown(label)}: {b[name]}" for name, label, _ in store.BOARDING_POINTS.get(b["kind"], ()) if b.get(name)]


def day_label(day):
    return date.fromisoformat(day).strftime("%d/%m/%Y")


def port_call_label(b, visible):
    call = b.get("portCall")
    if not call or call["next"] not in visible:
        return ""
    departure = f"{call['date']} {call['depart']}"
    text = i18n.t("Escala en {place} · siguiente salida {departure}").format(place=b["to"], departure=departure)
    return text + " · " + i18n.t("Horarios solapados") if call["overlap"] else text


def booking_html(b, members, show_private, connection, visible):
    label = [i18n.shown(KINDS[b["kind"]]), b.get("flightNumber") or b.get("trainNumber") or b.get("ship"), b.get("provider")]
    facts = boarding_points(b)
    if call := port_call_label(b, visible):
        facts.append(call)
    if group := b.get("multiLeg"):
        facts.append(i18n.t("Tramo {n} de {total}").format(n=group["position"], total=group["count"]))
    if b.get("platform"):
        facts.append(i18n.t("Andén {platform}").format(platform=b["platform"]))
    if b.get("arrive"):
        facts.append(end_label(b["kind"]) + " " + b["arrive"] + " · " + day_label(b.get("arriveDate") or b["date"]))
    if b.get("bagDropCloses"):
        cutoff = b["bagDropCloses"]
        if b.get("bagDropDate"):
            cutoff = day_label(b["bagDropDate"]) + " · " + cutoff
        facts.append(i18n.t("Cierre de equipaje {time}").format(time=cutoff))
    if b.get("checkOutDate"):
        facts.append(i18n.t("Salida del alojamiento {date}").format(date=day_label(b["checkOutDate"])))
    if b.get("durationMinutes") is not None:
        facts.append(i18n.t("Duración {minutes} min").format(minutes=b["durationMinutes"]))
    travelers = ", ".join(members[p] for p in b["travelers"])
    rows = [(i18n.t("Viajeros"), travelers)]
    if show_private:
        private = b.get("private", {})
        rows.extend([(i18n.t("Localizador"), private.get("locator")),
                     (i18n.t("Localizador común"), private.get("groupLocator")),
                     (i18n.t("Coche y asiento"), private.get("seat")), (i18n.t("Camarote"), private.get("cabin")),
                     (i18n.t("Equipaje incluido"), private.get("baggageAllowance")),
                     (i18n.t("Instrucciones de recogida"), private.get("pickupInstructions")),
                     (i18n.t("Instrucciones de devolución"), private.get("returnInstructions")),
                     (i18n.t("Nota privada"), private.get("note")),
                     (i18n.t("Dirección o punto de encuentro"), private.get("address")),
                     (i18n.t("Plazas reservadas"), str(private["partySize"]) if "partySize" in private else "")])
    details = "".join(f"<p><b>{key}</b> {escape(value)}</p>" for key, value in rows if value)
    if connection:
        margin = i18n.text(i18n.current(), connection["margin"]) or i18n.t("Duración del traslado pendiente")
        impact = i18n.text(i18n.current(), connection.get("impact", ""))
        gross = i18n.t("{minutes} min de margen bruto").format(minutes=connection["gross"])
        details += (f'<p class="connection"><b>{i18n.t("Conexión")}</b> {escape(impact)} {gross}. '
                    f'{escape(margin)}.</p>')
    time_label = hour(b) or i18n.t("Hora pendiente")
    if b["kind"] == "car":
        time_label = i18n.t("Recogida {time}").format(time=time_label)
    return (f'<article><p class="kind">{escape(" · ".join(filter(None, label)))}</p>'
            f'<h3><span class="time">{escape(time_label)}</span> {escape(title(b))}</h3>'
            + (f'<p>{escape(" · ".join(facts))}</p>' if facts else "") + details + "</article>")


def print_html(view, scope, show_private, connections):
    members = {m["id"]: m["name"] for m in view["members"]}
    bookings = sorted((b for b in view["bookings"] if scope == "group" or view["me"] in b["travelers"]),
                      key=lambda b: (b["date"], hour(b) or "99"))
    visible = {b["id"] for b in bookings}
    by_departure = {c["departing"]: c for c in connections}
    sections = []
    for day, group in groupby(bookings, key=lambda b: b["date"]):
        entries = "".join(booking_html(b, members, show_private, by_departure.get(b["id"]), visible) for b in group)
        sections.append(f'<section><h2>{day_label(day)}</h2>{entries}</section>')
    generated = datetime.now(ZoneInfo(view["timezone"])).strftime("%d/%m/%Y %H:%M")
    audience = i18n.t("Todo el grupo") if scope == "group" else i18n.t("Para {name}").format(name=members[view["me"]])
    if show_private:
        audience += " · " + i18n.t("Incluye tus datos privados disponibles")
    styles = STYLES.read_text(encoding="utf-8")
    if i18n.current() == "en":
        # El pie de página lo escribe la hoja de estilos, que se queda en español.
        styles = styles.replace('"Itinerario de viaje"', '"' + i18n.t("Itinerario de viaje") + '"')
    copy = i18n.t("Copia del {date} · Horarios en {zone}").format(date=generated, zone=escape(view["timezone"]))
    empty = "<p>" + i18n.t("No hay reservas para esta selección.") + "</p>"
    return f"""<!doctype html><html lang="{i18n.current()}"><head><meta charset="utf-8">
<title>{escape(view["title"])} · {i18n.t("Itinerario")}</title><style>{styles}</style></head>
<body><header><h1>{escape(view["title"])}</h1><p class="audience">{escape(audience)}</p>
<p>{copy}</p></header>
<main>{"".join(sections) or empty}</main></body></html>"""


def render_pdf(document):
    try:
        with document_slot(503):
            result = subprocess.run(
                ["weasyprint", "--encoding", "utf-8", "-", "-"], input=document.encode(),
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=90,
            )
        return result.stdout
    except FileNotFoundError as exc:
        raise store.Problem(503, "Instala WeasyPrint en el servidor para descargar el PDF.") from exc
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        raise store.Problem(503, "No se pudo generar el PDF. Puedes descargar la copia HTML.") from exc
