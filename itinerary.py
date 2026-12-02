"""Agenda imprimible de un miembro, elaborada con su vista autorizada del viaje."""

from datetime import date, datetime
from html import escape
from itertools import groupby
from pathlib import Path
import subprocess
from threading import BoundedSemaphore, Lock
from zoneinfo import ZoneInfo

import store


STYLES = Path(__file__).with_name("web") / "itinerary-print.css"
PDF_SLOTS = BoundedSemaphore(2)
PDF_RENDERER = Lock()
KINDS = {"flight": "Vuelo", "ferry": "Ferry", "transfer": "Traslado", "stay": "Alojamiento"}


def title(b):
    return b.get("location") or f"{b['from']} → {b['to']}"


def hour(b):
    return b.get("depart") or b.get("checkIn") or ""


def day_label(day):
    return date.fromisoformat(day).strftime("%d/%m/%Y")


def booking_html(b, members, show_private, connection):
    label = [KINDS[b["kind"]], b.get("flightNumber"), b.get("provider")]
    facts = []
    if b.get("arrive"):
        facts.append("Llegada " + b["arrive"] + " · " + day_label(b.get("arriveDate") or b["date"]))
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
        rows.extend([("Localizador", private.get("locator")), ("Nota privada", private.get("note"))])
    details = "".join(f"<p><b>{key}</b> {escape(value)}</p>" for key, value in rows if value)
    if connection:
        margin = connection["margin"] or "Duración del traslado pendiente"
        details += (f'<p class="connection"><b>Conexión</b> {connection["gross"]} min de margen bruto. '
                    f'{escape(margin)}.</p>')
    time_label = hour(b) or "Hora pendiente"
    return (f'<article><p class="kind">{escape(" · ".join(filter(None, label)))}</p>'
            f'<h3><span class="time">{escape(time_label)}</span> {escape(title(b))}</h3>'
            + (f'<p>{escape(" · ".join(facts))}</p>' if facts else "") + details + "</article>")


def print_html(view, scope, show_private, connections):
    members = {m["id"]: m["name"] for m in view["members"]}
    bookings = sorted((b for b in view["bookings"] if scope == "group" or view["me"] in b["travelers"]),
                      key=lambda b: (b["date"], hour(b) or "99"))
    by_departure = {c["departing"]: c for c in connections}
    sections = []
    for day, group in groupby(bookings, key=lambda b: b["date"]):
        entries = "".join(booking_html(b, members, show_private, by_departure.get(b["id"])) for b in group)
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
    if not PDF_SLOTS.acquire(blocking=False):
        raise store.Problem(503, "Se están preparando otros itinerarios. Vuelve a intentarlo en un momento.")
    try:
        # All traveler data is escaped text; the template and CSS use no external resources.
        # One request can wait while the other subsets fonts within the host's 384 MiB.
        with PDF_RENDERER:
            result = subprocess.run(
                ["weasyprint", "--encoding", "utf-8", "-", "-"], input=document.encode(),
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True, timeout=90,
            )
        return result.stdout
    except FileNotFoundError as exc:
        raise store.Problem(503, "Instala WeasyPrint en el servidor para descargar el PDF.") from exc
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        raise store.Problem(503, "No se pudo generar el PDF. Puedes descargar la copia HTML.") from exc
    finally:
        PDF_SLOTS.release()
