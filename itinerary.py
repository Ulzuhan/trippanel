"""Agenda imprimible de un miembro, elaborada con su vista autorizada del viaje."""

from datetime import date, datetime
from html import escape
from itertools import groupby
from pathlib import Path
import subprocess
from zoneinfo import ZoneInfo

import store
from document_work import document_slot


STYLES = Path(__file__).with_name("web") / "itinerary-print.css"
KINDS = {"flight": "Vuelo", "ferry": "Ferry", "train": "Tren", "transfer": "Traslado", "stay": "Alojamiento",
         "cruise": "Crucero", "car": "Coche de alquiler", **store.VISITS}


def end_label(kind):
    if kind == "car":
        return "Devolución"
    return "Fin" if kind in store.VISITS else "Llegada"


def title(b):
    return b.get("location") or f"{b['from']} → {b['to']}"


def hour(b):
    return b.get("depart") or b.get("checkIn") or ""


def boarding_points(b):
    return [f"{label}: {b[name]}" for name, label, _ in store.BOARDING_POINTS.get(b["kind"], ()) if b.get(name)]


def day_label(day):
    return date.fromisoformat(day).strftime("%d/%m/%Y")


def port_call_label(b, visible):
    call = b.get("portCall")
    if not call or call["next"] not in visible:
        return ""
    departure = f"{call['date']} {call['depart']}"
    text = f"Escala en {b['to']} · siguiente salida {departure}"
    return text + " · Horarios solapados" if call["overlap"] else text


def booking_html(b, members, show_private, connection, visible):
    label = [KINDS[b["kind"]], b.get("flightNumber") or b.get("trainNumber") or b.get("ship"), b.get("provider")]
    facts = boarding_points(b)
    if call := port_call_label(b, visible):
        facts.append(call)
    if group := b.get("multiLeg"):
        facts.append(f"Tramo {group['position']} de {group['count']}")
    if b.get("platform"):
        facts.append("Andén " + b["platform"])
    if b.get("arrive"):
        facts.append(end_label(b["kind"]) + " " + b["arrive"] + " · " + day_label(b.get("arriveDate") or b["date"]))
    if b.get("bagDropCloses"):
        facts.append("Cierre de equipaje " + b["bagDropCloses"])
    if b.get("checkOutDate"):
        facts.append("Salida del alojamiento " + day_label(b["checkOutDate"]))
    if b.get("durationMinutes") is not None:
        facts.append(f"Duración {b['durationMinutes']} min")
    travelers = ", ".join(members[p] for p in b["travelers"])
    rows = [("Viajeros", travelers)]
    if show_private:
        private = b.get("private", {})
        rows.extend([("Localizador", private.get("locator")), ("Localizador común", private.get("groupLocator")),
                     ("Coche y asiento", private.get("seat")), ("Camarote", private.get("cabin")),
                     ("Equipaje incluido", private.get("baggageAllowance")),
                     ("Instrucciones de recogida", private.get("pickupInstructions")),
                     ("Instrucciones de devolución", private.get("returnInstructions")),
                     ("Nota privada", private.get("note")), ("Dirección o punto de encuentro", private.get("address")),
                     ("Plazas reservadas", str(private["partySize"]) if "partySize" in private else "")])
    details = "".join(f"<p><b>{key}</b> {escape(value)}</p>" for key, value in rows if value)
    if connection:
        margin = connection["margin"] or "Duración del traslado pendiente"
        details += (f'<p class="connection"><b>Conexión</b> {connection["gross"]} min de margen bruto. '
                    f'{escape(margin)}.</p>')
    time_label = hour(b) or "Hora pendiente"
    if b["kind"] == "car":
        time_label = "Recogida " + time_label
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
    audience = "Todo el grupo" if scope == "group" else "Para " + members[view["me"]]
    if show_private:
        audience += " · Incluye tus datos privados disponibles"
    return f"""<!doctype html><html lang="es"><head><meta charset="utf-8">
<title>{escape(view["title"])} · Itinerario</title><style>{STYLES.read_text(encoding="utf-8")}</style></head>
<body><header><h1>{escape(view["title"])}</h1><p class="audience">{escape(audience)}</p>
<p>Copia del {generated} · Horarios en {escape(view["timezone"])}</p></header>
<main>{"".join(sections) or "<p>No hay reservas para esta selección.</p>"}</main></body></html>"""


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
