"""Servidor local de TripPanel. Arranque: python3 server.py."""

import argparse
import base64
import errno
import hashlib
import html
import io
import json
import logging
import os
import re
import shutil
import signal
import sqlite3
import tempfile
import threading
import zipfile
from contextlib import ExitStack, closing
from datetime import datetime, timezone
from functools import lru_cache
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from itertools import chain
from urllib.parse import parse_qs, quote, urlsplit
from zoneinfo import ZoneInfo

import assistant_api
import booking_changes
import booking_documents
import capture
import checklist
import costs
import device_push
import flight_history
import i18n
import identity
import idea_changes
import inbound
import imap_mail
import import_batches
import mcp_oauth
import migration
import notifications
import notes
import planning
import recovery
import reservation_review
import routing
import store
import trip_copy
import wallet
from itinerary import boarding_points, end_label, hour, port_call_label, print_html, render_pdf, title

ROOT = store.ROOT
LOG = logging.getLogger(__name__)
ASSETS = {
    "/": ("index.html", "text/html"),
    "/batch-import.js": ("batch-import.js", "text/javascript"),
    "/flight-history.js": ("flight-history.js", "text/javascript"),
    "/device-push.js": ("device-push.js", "text/javascript"),
    "/push-worker.js": ("push-worker.js", "text/javascript"),
    "/app.webmanifest": ("app.webmanifest", "application/manifest+json"),
    "/app-icon.png": ("app-icon.png", "image/png"),
    "/kaicorp-mark.png": ("kaicorp-mark.png", "image/png"),
    "/planner.js": ("planner.js", "text/javascript"),
    "/directory.js": ("directory.js", "text/javascript"),
    "/booking-documents.js": ("booking-documents.js", "text/javascript"),
    "/multileg.js": ("multileg.js", "text/javascript"),
    "/reservation-review.js": ("reservation-review.js", "text/javascript"),
    "/schedule.js": ("schedule.js", "text/javascript"),
    "/checklist.js": ("checklist.js", "text/javascript"),
    "/costs.js": ("costs.js", "text/javascript"),
    "/notes.js": ("notes.js", "text/javascript"),
    "/currencies.json": ("currencies.json", "application/json"),
    "/atlas.js": ("atlas.js", "text/javascript"),
    "/day-route.js": ("day-route.js", "text/javascript"),
    "/street-map.js": ("street-map.js", "text/javascript"),
    "/terminal-geometry.js": ("terminal-geometry.js", "text/javascript"),
    "/terminal-maps.js": ("terminal-maps.js", "text/javascript"),
    "/flight-status.js": ("flight-status.js", "text/javascript"),
    "/guia-filipinas": ("passenger-guide.html", "text/html"),
    "/passenger-guide.js": ("passenger-guide.js", "text/javascript"),
    "/passenger-guide.css": ("passenger-guide.css", "text/css"),
    "/land.json": ("land.json", "application/json"),
    "/mcp-consent.js": ("mcp-consent.js", "text/javascript"),
    "/app.js": ("app.js", "text/javascript"),
    "/i18n.js": ("i18n.js", "text/javascript"),
    "/i18n-en.js": ("i18n-en.js", "text/javascript"),
    "/style.css": ("style.css", "text/css"),
}
for name, mime in (
    ("leaflet.js", "text/javascript"), ("leaflet.css", "text/css"), ("LICENSE", "text/plain"),
    ("images/layers.png", "image/png"), ("images/layers-2x.png", "image/png"),
    ("images/marker-icon.png", "image/png"), ("images/marker-icon-2x.png", "image/png"),
    ("images/marker-shadow.png", "image/png"),
):
    path = "vendor/leaflet/" + name
    ASSETS["/" + path] = (path, mime)
for name in (
    "sofia-sans-latin.woff2", "sofia-sans-latin-ext.woff2",
    "sofia-sans-extra-condensed-latin.woff2", "sofia-sans-extra-condensed-latin-ext.woff2",
):
    ASSETS["/fonts/" + name] = ("fonts/" + name, "font/woff2")
ASSETS["/fonts/OFL.txt"] = ("fonts/OFL.txt", "text/plain")
ESC = html.escape


# Dónde entra en web/index.html lo que une TripPanel al resto de KaiCorp Labs.
HOUSE_ACCOUNT = "account.kaicorplabs.com"
HOUSE_OFF = ("0", "false", "no", "off")
HOUSE_BRAND = '<a class="brand"'
HOUSE_LANGUAGES = '<nav class="languages"'
HOUSE_GRID = "".join(
    f'<rect x="{x}" y="{y}" width="4" height="4" rx="1"/>' for y in (4, 10, 16) for x in (4, 10, 16)
)


def house_links_config(cfg=None):
    """El selector de aplicaciones y los enlaces del pie salen donde TripPanel es una herramienta más de
    KaiCorp Labs: cuando la cuenta es la de KaiCorp Account. KAICORP_FOOTER_LINKS, la variable del resto
    de herramientas, los fuerza o los apaga."""
    asked = os.getenv("KAICORP_FOOTER_LINKS", "").strip().lower()
    if asked:
        return asked not in HOUSE_OFF
    return bool(cfg and urlsplit(cfg.account_url).hostname == HOUSE_ACCOUNT)


def house_links(page, lang):
    """La portada con el selector de aplicaciones en la cabecera y los servicios en el pie.

    Mismos nombres, orden y clases kc-switcher-* que kaicorplabs-web/theme: allí se decide
    qué herramientas hay; aquí se escribe a mano porque TripPanel no usa React."""
    if page.count(HOUSE_BRAND) != 1 or page.count(HOUSE_LANGUAGES) != 1:
        raise ValueError("index.html debe tener una marca y un selector de idioma.")
    apps = (
        ("TabUp", "https://tabup.kaicorplabs.com", i18n.tr(lang, "Gastos compartidos")),
        ("QR-Forge", "https://qr.kaicorplabs.com", i18n.tr(lang, "Códigos QR dinámicos")),
        ("DocDrop", "https://docdrop.kaicorplabs.com", i18n.tr(lang, "Envíos de archivos cifrados")),
        ("SecretDrop", "https://secret.kaicorplabs.com", i18n.tr(lang, "Secretos de un solo uso")),
        ("Pixelforge", "https://pixel.kaicorplabs.com", i18n.tr(lang, "Herramientas de imagen")),
        ("LinkUp", "https://link.kaicorplabs.com", i18n.tr(lang, "Enlaces cortos privados")),
        ("TripPanel", "https://trippanel.kaicorplabs.com", i18n.tr(lang, "Itinerarios de grupo")),
    )
    label = ESC(i18n.tr(lang, "Aplicaciones de KaiCorp Labs"))
    here, badge = ' aria-current="page"', f'<span class="kc-switcher-badge">{ESC(i18n.tr(lang, "Actual"))}</span>'
    rows = "".join(
        f'<li><a class="kc-switcher-link" href="{url}"{here if name == "TripPanel" else ""}>'
        f'<span class="kc-switcher-meta"><span>{name}</span><span class="kc-switcher-desc">{ESC(about)}</span></span>'
        f'{badge if name == "TripPanel" else ""}</a></li>'
        for name, url, about in apps
    )
    switcher = (
        f'<button type="button" class="kc-switcher-btn" popovertarget="kc-app-switcher" aria-label="{label}" title="{label}">'
        f'<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">{HOUSE_GRID}</svg></button>'
        f'<nav id="kc-app-switcher" class="kc-switcher-panel" popover aria-label="{label}">'
        f'<p class="kc-switcher-title">KaiCorp Labs</p><ul class="kc-switcher-list">{rows}</ul>'
        '<hr class="kc-switcher-sep"><div class="kc-switcher-foot">'
        f'<a class="kc-switcher-link" href="https://account.kaicorplabs.com/">{ESC(i18n.tr(lang, "Tu cuenta"))}</a>'
        '<a class="kc-switcher-link" href="https://kaicorplabs.com/">kaicorplabs.com</a></div></nav>'
    )
    services = (
        f'<nav class="house-services" aria-label="{ESC(i18n.tr(lang, "Servicios de KaiCorp Labs"))}">'
        + "".join(
            f'<span aria-current="page">{name}</span>' if name == "TripPanel" else f'<a href="{url}">{name}</a>'
            for name, url, _ in apps
        )
        + '<span class="house-sep" aria-hidden="true">·</span>'
        f'<a href="https://account.kaicorplabs.com/">{ESC(i18n.tr(lang, "Cuenta"))}</a>'
        f'<a class="house-privacy" href="https://kaicorplabs.com/privacy/">{ESC(i18n.tr(lang, "Privacidad"))}</a></nav>'
    )
    return page.replace(HOUSE_BRAND, switcher + HOUSE_BRAND).replace(HOUSE_LANGUAGES, services + HOUSE_LANGUAGES)


def street_map_config():
    template = os.getenv("TRIPPANEL_STREET_TILES", "").strip()
    if not template:
        return None
    url = urlsplit(template)
    coordinates = re.findall(r"\{[^{}]*\}", url.path)
    if (url.scheme != "https" or not re.fullmatch(r"[a-zA-Z0-9.-]+(?::[0-9]+)?", url.netloc)
            or not url.hostname or url.port == 0 or url.query or url.fragment
            or sorted(coordinates) != ["{x}", "{y}", "{z}"]
            or not re.fullmatch(r"[a-zA-Z0-9/_.~%-]+", re.sub(r"\{[xyz]\}", "0", url.path))):
        raise ValueError("TRIPPANEL_STREET_TILES requiere una URL HTTPS con {z}, {x} e {y} en la ruta.")
    return {"tiles": template, "origin": "https://" + url.netloc, "host": url.hostname}


def offline_map(bookings, places, connections=()):
    if not any(
        p.get("lat") is not None for slots in places.values() for p in slots.values()
    ):
        return (f"<section><h2>{i18n.t('Mapa del viaje')}</h2>"
                f"<p>{i18n.t('No hay paradas con coordenadas disponibles.')}</p></section>")
    fields = (
        "id",
        "kind",
        "from",
        "to",
        "location",
        "date",
        "depart",
        "arrive",
        "arriveDate",
        "bagDropCloses",
        "bagDropDate",
        "checkIn",
        "checkOutDate",
        "portCall",
    )
    safe_bookings = [{k: b[k] for k in fields if k in b} for b in bookings]
    windows = [{k: c[k] for k in ("arriving", "departing", "gross", "day")} for c in connections]
    payload = json.dumps({"bookings": safe_bookings, "places": places, "connections": windows}).replace(
        "<", r"\u003c"
    )
    days = sorted(
        {b.get("arriveDate") or b["date"] for b in bookings}
        | {b["date"] for b in bookings}
        | {b["bagDropDate"] for b in bookings if b.get("bagDropDate")}
        | {b["checkOutDate"] for b in bookings if b.get("checkOutDate")}
    )
    options = "".join(f'<option value="{ESC(day)}">{ESC(day)}</option>' for day in days)
    selector = f'<select id="offline-day"><option value="">{i18n.t("Todos los días")}</option>{options}</select>'
    if any(b.get("portCall", {}).get("date", "") > (b.get("arriveDate") or b["date"]) for b in bookings):
        selector = f'<input id="offline-day" type="date" min="{ESC(days[0])}" max="{ESC(days[-1])}">'
    web = ROOT / "web"
    return f"""<section><h2>{i18n.t("Mapa del viaje")}</h2>
        <label>{i18n.t("Día del viaje")} {selector}</label>
        <canvas id="offline-map" role="img" aria-label="{i18n.t("Mapa de las paradas numeradas")}" style="display:block;width:100%;max-width:46rem;height:240px;margin-top:1rem" ></canvas>
        <small>{i18n.t("Cartografía de Natural Earth · líneas entre paradas")}</small><ol id="offline-stops"></ol>
        <script id="map-data" type="application/json">{payload}</script>
        <script id="map-land" type="application/json">{(web / "land.json").read_text()}</script>
        <script>{(web / "atlas.js").read_text()}</script><script>{(web / "offline-map.js").read_text()}</script></section>"""


# La página autónoma lleva los colores de la app. Guardada como archivo no pide nada a la
# red: las tipografías solo se enlazan en las páginas que sirve TripPanel.
PAGE_FONTS = "".join(re.findall(r"@font-face \{.*?\n\}\n", (ROOT / "web" / "style.css").read_text(encoding="utf-8"), re.S))
PAGE_STYLE = """
body{overflow-wrap:anywhere}#offline-next{padding:1rem;background:#fc0;border-radius:6px}#offline-next a{font-weight:700;color:inherit;display:inline-block;padding:.6rem 0}
body{font:16px/1.5 "Sofia Sans",system-ui,-apple-system,"Segoe UI",sans-serif;color:#12233f;background:#f1f3f6;max-width:46rem;margin:2.5rem auto;padding:0 1.2rem}
main>strong{display:flex;align-items:center;gap:.5rem;font-weight:800}
main>strong::before{content:"tp";content:"tp" / "";display:grid;place-items:center;width:1.75rem;height:1.75rem;border-radius:4px;background:#fc0;font:800 1.3rem/1 "Sofia Sans Extra Condensed","Sofia Sans","Arial Narrow",system-ui,sans-serif}
h1{font-size:2.6rem;line-height:1.05;font-weight:800;margin:.5em 0 .15em}h1+p,small{color:#56667b}
h2{font-size:1.12rem;margin:.3em 0}h2 .t{font:700 1.7rem/1 "Sofia Sans Extra Condensed","Sofia Sans","Arial Narrow",system-ui,sans-serif;font-variant-numeric:tabular-nums lining-nums}
li{border-top:1px solid #b7c2cf;padding:1rem 0;list-style:none}ul{padding:0}p{margin:.3em 0}a[href]{color:#1657c7;text-underline-offset:3px}
a[data-file]:not([href]){font-weight:700}
section{margin-top:1.4rem}nav{margin:.5rem 0}nav strong{border-bottom:3px solid #fc0}
button,input,select,textarea{font:inherit;color:inherit;max-width:100%;box-sizing:border-box}
button{border:1.5px solid #12233f;border-radius:4px;background:#fff;padding:.3rem .7rem;font-weight:700}button:disabled{border-color:#b7c2cf;color:#56667b}
input:not([type=checkbox]):not([type=radio]),select,textarea{border:1.5px solid #8492a6;border-radius:4px;background:#fff;padding:.3rem .45rem}
#offline-route form,#offline-route label:not([hidden]){display:grid;gap:.35rem}#offline-route select{max-width:100%}#offline-route label.check:not([hidden]){display:block}#offline-route ol li{list-style:decimal}"""


# Scripts que la copia sin conexión puede incrustar. En inglés, la página lleva antes su
# diccionario e i18n.js; en español no carga nada más.
OFFLINE_SCRIPTS = ("atlas.js", "day-route.js", "flight-status.js", "offline-checklist.js", "offline-ideas.js",
                   "offline-map.js", "offline-notes.js", "schedule.js", "terminal-maps.js")


def available_documents(booking):
    """El original mantiene la clave de selección del tramo, incluso en itinerarios compartidos."""
    private = booking.get("private", {})
    if private.get("attachment"):
        yield {"id": booking["id"], "original": private.get("documentId", booking["id"]),
               "previous": booking.get("ticketChanged") or booking.get("revision")}
    for document in private.get("documents", []):
        yield {**document, "original": document["id"]}


def iter_itinerary_html(view, *, places=None, connections=(), extra_sections="", sections=(), selected=(),
                        load_document=None, edit_schedule=False, document_paths=None, fonts=False, instructions=False):
    """Produce fragmentos de una página autónoma, en el orden de la agenda."""
    updated = datetime.now(ZoneInfo(view["timezone"])).strftime("%d/%m/%Y %H:%M")
    updated = i18n.t("Actualizado el {date}").format(date=updated)
    # Solo la copia de un perfil lleva scripts; el resumen compartido y la demo, ninguno.
    scripts = i18n.page_scripts(OFFLINE_SCRIPTS) if view.get("me") and i18n.current() == "en" else ""
    yield f"""<!doctype html><html lang="{i18n.current()}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{ESC(view["title"])} · TripPanel</title><style>{PAGE_FONTS if fonts else ""}{PAGE_STYLE}</style>{scripts}
<main><strong>TripPanel</strong><h1>{ESC(view["title"])}</h1><p>{updated} · {ESC(view["timezone"])}</p>
"""
    moments = {}
    if view.get("me"):
        moments = store.booking_instants(view["bookings"], view["me"], view["timezone"])
        notice = i18n.t("Esta copia no se actualiza sola. Si cambia el viaje, descarga otra.")
        count = i18n.t("Billetes seleccionados · {n}").format(n=len(set(selected)))
        yield (f'<p>{count}. {notice}</p><section id="offline-next" hidden>'
               '<strong></strong><h2></h2><p></p><a></a></section>')
        if document_paths and selected:
            yield "<p>" + i18n.t("Para abrir un billete, busca su número en la carpeta adjuntos junto a esta agenda.") + "</p>"
    yield "<ul>"
    edit_schedule = edit_schedule and any(b.get("canPropose") for b in view["bookings"])
    visible = {b["id"] for b in view["bookings"]}
    remaining = set(selected)
    embedded = set()

    def ticket_order(document):
        # Como en Hoy, una revisión reciente prevalece sobre la audiencia.
        if not document.get("name"):
            rank = 2
        elif "travelers" not in document:
            rank = 1
        else:
            rank = 3 if document["travelers"] else 0
        return bool(document["previous"]), rank

    has_flight_plans = False
    has_flight_status = False
    for b in sorted(
        view["bookings"], key=lambda item: (item["date"], hour(item) or "99")
    ):
        detail = " · ".join(
            filter(
                None,
                (
                    b.get("flightNumber"),
                    *boarding_points(b),
                    i18n.shown(store.VISITS.get(b["kind"])),
                    port_call_label(b, visible),
                    " · ".join(filter(None, (i18n.t("Crucero"), b.get("ship")))) if b["kind"] == "cruise" else "",
                    i18n.t("Tramo {n} de {total}").format(n=b["multiLeg"]["position"], total=b["multiLeg"]["count"])
                    if b.get("multiLeg") else "",
                    i18n.t("Coche de alquiler") + " · " + i18n.t("Recogida") if b["kind"] == "car" else "",
                    " ".join(filter(None, (i18n.t("Tren"), b.get("trainNumber")))) if b["kind"] == "train" else "",
                    i18n.t("Andén {platform}").format(platform=b["platform"]) if b.get("platform") else "",
                    f"{end_label(b['kind'])} {b.get('arriveDate') or b['date']} · {b['arrive']}"
                    if b.get("arrive")
                    else "",
                    i18n.t("Salida del alojamiento {date}").format(date=b["checkOutDate"])
                    if b.get("checkOutDate")
                    else "",
                    i18n.t("Cierre de equipaje {time}").format(time=" ".join(
                        filter(None, (b.get("bagDropDate"), b["bagDropCloses"]))))
                    if b.get("bagDropCloses")
                    else "",
                ),
            )
        )
        clock = f'<span class="t">{ESC(hour(b))}</span>' if hour(b) else i18n.t("Hora pendiente")
        attributes = ""
        if b["id"] in moments:
            labels = {"bagDropCloses": i18n.t("Cierre de equipaje"), "checkIn": i18n.t("Entrada"),
                      "depart": (i18n.t("Inicio") if b["kind"] in store.VISITS else
                                 i18n.t("Recogida") if b["kind"] == "car" else i18n.t("Salida")),
                      "arrive": end_label(b["kind"])}
            times = []
            for key, instant in moments[b["id"]].items():
                if instant is not None:
                    day = store.milestone_day(b, key)
                    times.append([instant // 60, f"{labels[key]} · {day} · {b[key]}"])
            attributes = f' id="tramo-{ESC(b["id"])}" data-moments="{ESC(json.dumps(times))}" data-title="{ESC(title(b))}"'
        yield (
            f"<li{attributes}><small>{ESC(b['date'])}</small><h2>{clock} · {ESC(title(b))}</h2>"
            f"<p>{ESC(detail)}</p>"
        )
        if instructions and view.get("me"):
            for key, label in (("pickupInstructions", i18n.t("Recogida")), ("returnInstructions", i18n.t("Devolución"))):
                if text := b.get("private", {}).get(key):
                    yield f"<p><b>{label}</b> · {ESC(text)}</p>"
        if view.get("me") and b.get("trackingNumber"):
            has_flight_status = True
            yield (f'<div data-flight-status="{ESC(b["trackingNumber"])}" data-day="{ESC(b["date"])}" '
                   f'data-origin-day="{ESC(b.get("trackingDate", ""))}"></div>')
        if places is not None and b["kind"] == "flight":
            has_flight_plans = True
            flight = {key: b[key] for key in ("kind", "from", "to", "departureTerminal", "arrivalTerminal") if key in b}
            payload = json.dumps({"booking": flight, "places": places.get(b["id"], {})})
            yield f'<div data-flight-plans="{ESC(payload)}"></div>'
        if edit_schedule and b.get("canPropose"):
            yield booking_changes.edit_button(b)
        if any(doc["id"] in remaining for doc in available_documents(b)):
            yield f'<div id="adjuntos-{ESC(b["id"])}"></div>'
        for document in sorted(available_documents(b), key=ticket_order):
            choice = document["id"]
            if choice not in remaining:
                continue
            remaining.remove(choice)
            original = document["original"]
            anchor = "billete-" + ESC(original)
            if document.get("name"):
                # No guardar la lista de personas con las que se compartió el archivo.
                audience = (i18n.t("Compartido contigo") if "travelers" not in document else
                            i18n.t("Compartido por ti") if document["travelers"] else i18n.t("Solo tú"))
                yield f'<p><strong>{ESC(document["name"])}</strong> · {audience}</p>'
            if document_paths is not None:
                path = ESC(document_paths[choice])
                caption = i18n.t("Billete anterior al cambio") if document["previous"] else i18n.t("Billete")
                marker = " data-previous" if document["previous"] else ""
                yield f'<p{marker}>{caption} · <a data-file="{path}">{path}</a></p>'
            elif original in embedded:
                yield f'<p><a href="#{anchor}">{i18n.t("Ver billete compartido")}</a></p>'
            else:
                embedded.add(original)
                yield f'<div id="{anchor}">'
                yield from attachment_html(load_document(choice), document["previous"], document.get("name"))
                yield "</div>"
        yield "</li>"
    if remaining:
        raise store.Problem(404, "Reserva no disponible.")
    if not view["bookings"]:
        yield "<li>" + i18n.t("Aún no hay reservas.") + "</li>"
    by_id = {b["id"]: b for b in view["bookings"]}
    pending = i18n.t("Duración del traslado pendiente")
    transfers = "".join(
        f'<li><strong>{ESC(b["day"])} · {ESC(title(by_id[b["departing"]]))}</strong>'
        + (f'<p><strong>{ESC(i18n.text(i18n.current(), b["impact"]))}</strong></p>' if b.get("impact") else "")
        + f'<p>{i18n.t("{minutes} min de margen bruto").format(minutes=b["gross"])}. '
        f'{ESC(i18n.text(i18n.current(), b["margin"]) or pending)}.</p></li>'
        for b in connections
    )
    connections_html = f"<section><h2>{i18n.t('Mis conexiones')}</h2><ul>{transfers}</ul></section>" if transfers else ""
    yield "</ul>" + connections_html + extra_sections
    yield from sections
    if moments or (view.get("me") and document_paths and selected):
        yield "<script>" + (ROOT / "web" / "offline-next.js").read_text(encoding="utf-8") + "</script>"
    if has_flight_status:
        yield "<script>" + (ROOT / "web" / "flight-status.js").read_text(encoding="utf-8") + "</script>"
    if places is not None:
        yield offline_map(view["bookings"], places, connections)
        if has_flight_plans:
            for script in ("terminal-geometry.js", "terminal-maps.js"):
                yield "<script>" + (ROOT / "web" / script).read_text(encoding="utf-8") + "</script>"
        yield ('<details id="offline-route"><summary>' + i18n.t("Ordenar paradas") + '</summary><div></div></details><script>' +
               (ROOT / "web" / "day-route.js").read_text(encoding="utf-8") + '</script>')
    if edit_schedule:
        yield (f'<script data-trip="{ESC(view["id"])}" data-member="{ESC(view["me"])}">' +
               (ROOT / "web" / "schedule.js").read_text(encoding="utf-8") + "</script>")
    yield "</main></html>"


# El enlace público se abre en el idioma de quien lo abre (cookie, si no español) y se
# cambia aquí; ?lang= en /s/… guarda la elección como en la portada.
SUMMARY_LANGUAGE = {
    "es": '<p><a href="?lang=en" hreflang="en" lang="en">English</a></p>',
    "en": '<p><a href="?lang=es" hreflang="es" lang="es">Español</a></p>',
}


def shared_summary(db, trip, public=False):
    view = store.trip_view(db, trip)
    page = "".join(iter_itinerary_html(view, fonts=True))
    if public:
        page = page.replace("<ul>", SUMMARY_LANGUAGE[i18n.current()] + "<ul>", 1)
    return page, "text/html; charset=utf-8", None


def attachment_html(original, revision, name=None):
    ext = original["name"].rsplit(".", 1)[-1]
    yield f'<p><a href="data:{capture.FORMATS[ext]};base64,'
    content = memoryview(original["content"])
    chunk = 3 * 16384  # Keep intermediate Base64 blocks aligned and free of padding.
    for offset in range(0, len(content), chunk):
        yield base64.b64encode(content[offset:offset + chunk]).decode("ascii")
    caption = i18n.t("Guardar billete anterior al cambio") if revision else i18n.t("Guardar billete {ext}").format(ext=ext.upper())
    filename = name or i18n.t("billete.{ext}").format(ext=ext)
    yield f'" download="{ESC(filename)}">{caption}</a></p>'


def offline_agenda(db, trip, member, view):
    """La misma huella para Hoy y el archivo, calculada solo sobre la vista autorizada."""
    agenda = {"planned": trip_copy.planned(db, trip), "connections": planning.connections(db, view, member),
              "checklist": checklist.visible(db, trip, member)}
    owner = store.digest(json.dumps([trip, member["id"]]))
    # Las versiones de los documentos cambian incluso cuando se conserva el nombre.
    snapshot = [owner, view["title"], view["date"], view["timezone"], view["bookings"], agenda]
    agenda["offlineCopy"] = {"owner": owner, "version": store.digest(json.dumps(snapshot, sort_keys=True))}
    return agenda


def write_trip_html(output, db, trip, member, selected, include_places, cost_data, note_scope="none", idea_scope="none",
                    edit_schedule=False, include_guide=False, as_folder=False, instructions=False):
    places = planning.member_places(db, trip, member) if include_places else None
    view = store.trip_view(db, trip, member)
    agenda = offline_agenda(db, trip, member, view)
    extra = checklist.offline_html(view, agenda["checklist"], member["role"] != "viewer")
    if include_guide:
        guide = (ROOT / "web" / "passenger-guide.js").read_text(encoding="utf-8")
        style = (ROOT / "web" / "passenger-guide.css").read_text(encoding="utf-8")
        extra += (f'<style>{style}</style><details><summary>{i18n.t("Visados y derechos en Filipinas")}</summary><div data-passenger-guide></div>'
                  f'<script>{guide}</script></details>')
    planned = sorted(agenda["planned"], key=lambda b: (b["date"], hour(b)))
    if planned:
        rows = "".join(f"<li>{ESC(b['date'])} · {ESC(hour(b) or i18n.t('Hora pendiente'))} · {ESC(title(b))}</li>" for b in planned)
        extra += "<section><h2>" + i18n.t("Itinerario por confirmar") + "</h2><ul>" + rows + "</ul></section>"
    if cost_data is not None:
        extra += costs.offline_html(cost_data, view["members"], {b["id"]: title(b) for b in view["bookings"]})
    with ExitStack() as stack:
        paths = None
        if as_folder:
            archive = stack.enter_context(zipfile.ZipFile(output, "w"))
            files = write_zip_documents(archive, db, trip, member, view["bookings"], selected, metadata=False)
            paths = {f.get("documentId", f["bookingId"]): f["path"] for f in files}
            entry = zipfile.ZipInfo(i18n.t("viaje.html"), datetime.now().timetuple()[:6])
            entry.compress_type = zipfile.ZIP_DEFLATED
            output = stack.enter_context(archive.open(entry, "w", force_zip64=True))
        parts = iter_itinerary_html(view, places=places, connections=agenda["connections"],
                                    extra_sections=extra, selected=selected, edit_schedule=edit_schedule, document_paths=paths,
                                    instructions=instructions,
                                    sections=chain(
                                        notes.offline_html(db, trip, member, note_scope) if note_scope != "none" else (),
                                        idea_changes.offline_html(db, trip, member, idea_scope, include_places, view["date"])
                                        if idea_scope != "none" else ()),
                                    load_document=lambda bid: store.document(db, trip, member, bid))
        for part in parts:
            output.write(part.encode())
    return agenda["offlineCopy"]["version"]


def write_zip_documents(archive, db, trip, member, bookings, selected, *, metadata):
    allowed = {d["id"]: (b["id"], d["original"]) for b in bookings for d in available_documents(b)}
    if not all(bid in allowed for bid in selected):
        raise store.Problem(404, "Billete no disponible.")
    written = {}
    files = []
    for choice in dict.fromkeys(selected):
        bid, original = allowed[choice]
        if original not in written:
            row = store.document(db, trip, member, choice)
            ext = row["name"].rsplit(".", 1)[-1]
            path = f"adjuntos/{len(written) + 1:04d}.{ext}"
            archive.writestr(path, row["content"])
            entry = {"path": path}
            if choice != bid:
                entry["documentId"] = choice
            if metadata:
                entry.update(name=row["name"], mediaType=capture.FORMATS[ext], bytes=len(row["content"]),
                             sha256=hashlib.sha256(row["content"]).hexdigest())
            written[original] = entry
        files.append({"bookingId": bid, **written[original]})
    return files


def write_trip_zip(output, db, trip, member, selected, include_places, cost_data=None, note_scope="none"):
    view = store.trip_view(db, trip, member)
    plan = planning.member_view(db, trip, member)
    cancelled = {b["id"] for b in view["cancelled"]}
    manifest = {
        "schemaVersion": 1,
        "exportedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "trip": {key: view[key] for key in ("id", "title", "date", "timezone")},
        "memberId": member["id"],
        "members": [{key: person[key] for key in ("id", "name", "role")} for person in view["members"]],
        "bookings": [],
        "planned": trip_copy.planned(db, trip),
        "changes": [change for change in view["changes"] if change["booking"] not in cancelled],
        "connections": planning.connections(db, view, member),
        "ideas": plan["ideas"],
        "checklist": checklist.visible(db, trip, member),
    }
    if cost_data is not None:
        manifest["costs"] = cost_data
    for booking in view["bookings"]:
        entry = {key: value for key, value in booking.items() if key not in ("canPropose", "private")}
        if "private" in booking:
            entry["private"] = {key: value for key, value in booking["private"].items()
                                if key not in ("allowedMembers", "attachment", "documentId", "documents")}
        manifest["bookings"].append(entry)
    if include_places:
        manifest["places"] = plan["places"]
    else:
        for idea in manifest["ideas"]:
            idea.pop("lat", None)
            idea.pop("lon", None)
    with zipfile.ZipFile(output, "w") as archive:
        if note_scope != "none":
            manifest["notesFile"] = "notas.json"
            info = zipfile.ZipInfo(manifest["notesFile"], datetime.now().timetuple()[:6])
            info.compress_type = zipfile.ZIP_DEFLATED
            with archive.open(info, "w", force_zip64=True) as output_notes:
                notes.write_json(output_notes, db, trip, member, note_scope)
        manifest["attachments"] = write_zip_documents(archive, db, trip, member, view["bookings"], selected, metadata=True)
        archive.writestr("viaje.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
                         compress_type=zipfile.ZIP_DEFLATED)


def ics_text(value):
    return (
        value.replace("\\", "\\\\")
        .replace("\r", "")
        .replace("\n", "\\n")
        .replace(",", "\\,")
        .replace(";", "\\;")
    )


def calendar(view):
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//TripPanel//Agenda//ES",
        "CALSCALE:GREGORIAN",
    ]
    first_legs = {b["multiLeg"]["id"]: b["id"] for b in view["bookings"]
                  if b.get("multiLeg", {}).get("position") == 1 and hour(b)}
    for b in view["bookings"]:
        dt = store.local_instant(b["date"], hour(b), view["timezone"]) if hour(b) else None
        if dt is None and b["kind"] != "stay":
            continue
        stamp = datetime.fromisoformat(b["updated"]).astimezone(timezone.utc)
        summary = " ".join(filter(None, (b.get("flightNumber"), title(b))))
        details = []
        if b["kind"] in (*store.BOARDING_POINTS, "train", "transfer"):
            # Las etiquetas en inglés son las que capture.suggest reconoce al reimportar el .ics.
            route = [i18n.t("Origen: {place}").format(place=b["from"]), i18n.t("Destino: {place}").format(place=b["to"]),
                     *boarding_points(b)]
            if b.get("flightNumber"):
                route.append(i18n.t("Vuelo: {number}").format(number=b["flightNumber"]))
            if b.get("bagDropCloses"):
                cutoff_day = store.milestone_day(b, "bagDropCloses")
                cutoff = store.local_instant(cutoff_day, b["bagDropCloses"], view["timezone"])
                if cutoff:
                    local = cutoff.astimezone(ZoneInfo(view["timezone"])).isoformat(sep=" ", timespec="minutes")
                else:
                    local = f'{cutoff_day} {b["bagDropCloses"]} ({view["timezone"]})'
                route.append(i18n.shown(migration.BAG_DROP_LABEL) + local)
            if b["kind"] == "train":
                summary = " ".join(filter(None, (i18n.t("Tren"), b.get("trainNumber"), title(b))))
                if b.get("trainNumber"):
                    route.append(i18n.t("Número de tren: {number}").format(number=b["trainNumber"]))
                if b.get("platform"):
                    route.append(i18n.t("Andén: {platform}").format(platform=b["platform"]))
            details.extend(["CATEGORIES:" + b["kind"].upper(), "DESCRIPTION:" + ics_text("\n".join(route))])
        if group := b.get("multiLeg"):
            first = first_legs.get(group["id"])
            if group["position"] > 1 and first:
                details.append(f"RELATED-TO;RELTYPE=SIBLING:{view['id']}.{first}@trippanel")
        if b["kind"] in store.VISITS:
            summary = i18n.shown(store.VISITS[b["kind"]]) + ": " + title(b)
            details.extend(["LOCATION:" + ics_text(b["location"]), "CATEGORIES:" + b["kind"].upper()])
        if b["kind"] == "car":
            summary = i18n.t("Coche de alquiler") + ": " + title(b)
            offices = (i18n.t("Oficina de recogida: {place}").format(place=b["from"]) + "\n"
                       + i18n.t("Oficina de devolución: {place}").format(place=b["to"]))
            details.extend(["CATEGORIES:CAR", "LOCATION:" + ics_text(b["from"]), "DESCRIPTION:" + ics_text(offices)])
        if b["kind"] == "cruise":
            summary = " · ".join(filter(None, (i18n.t("Crucero"), b.get("ship"), title(b))))
            ports = (i18n.t("Puerto de salida: {port}").format(port=b["from"]) + "\n"
                     + i18n.t("Puerto de llegada: {port}").format(port=b["to"]))
            if b.get("ship"):
                ports += "\n" + i18n.t("Barco: {ship}").format(ship=b["ship"])
            details.extend(["CATEGORIES:CRUISE", "LOCATION:" + ics_text(b["from"]), "DESCRIPTION:" + ics_text(ports)])
        if b["kind"] == "stay":
            details.extend(["CATEGORIES:STAY", "LOCATION:" + ics_text(b["location"])])
            if dt is None:
                summary += " · " + i18n.t("Hora pendiente")
                if b.get("checkOutDate"):
                    details.append("DTEND;VALUE=DATE:" + b["checkOutDate"].replace("-", ""))
        if dt is not None and b.get("arrive"):
            end = store.local_instant(b.get("arriveDate") or b["date"], b["arrive"], view["timezone"])
            if end and end > dt:
                details.append(f"DTEND:{end:%Y%m%dT%H%M%SZ}")
        lines.extend(
            [
                "BEGIN:VEVENT",
                f"UID:{view['id']}.{b['id']}@trippanel",
                f"SEQUENCE:{b['revision']}",
                f"DTSTAMP:{stamp:%Y%m%dT%H%M%SZ}",
                f"DTSTART:{dt:%Y%m%dT%H%M%SZ}" if dt else "DTSTART;VALUE=DATE:" + b["date"].replace("-", ""),
                "SUMMARY:" + ics_text(summary),
                *details,
                *(
                    [
                        "DESCRIPTION:"
                        + ics_text(i18n.shown(migration.CHECKOUT_LINE).format(date=b["checkOutDate"]))
                    ]
                    if b.get("checkOutDate")
                    else []
                ),
                "END:VEVENT",
            ]
        )
    lines.append("END:VCALENDAR")
    output = []
    for line in lines:
        current = bytearray()
        for char in line:
            encoded = char.encode()
            if len(current) + len(encoded) > 75:
                output.append(bytes(current))
                current = bytearray(b" ")
            current.extend(encoded)
        output.append(bytes(current))
    return b"\r\n".join(output) + b"\r\n"


@lru_cache(maxsize=10)
def public_example(step, lang):
    """Página pública del viaje de ejemplo. `lang` es el idioma en curso: la caché va por idioma."""
    labels = [
        i18n.t("Reservas iniciales"),
        i18n.t("Billete reenviado"),
        i18n.t("Oferta de cambio"),
        i18n.t("Reprogramación aprobada"),
        i18n.t("Aviso contradictorio"),
    ]
    with closing(store.connect(":memory:")) as db:
        store.initialize(db)
        db.execute("INSERT INTO sessions VALUES('example')")
        trip = store.create_trip(db, "example", {}, demo=True)
        member = store.get_member(db, trip, "example")
        for n in range(1, step + 1):
            store.import_demo_message(db, trip, member, "m0" + str(n))
            if n == 3:
                store.approve(db, trip, member, "m03")
        view = store.trip_view(db, trip)
    controls = " · ".join(
        f'<a href="/demo?paso={n}">{ESC(label)}</a>'
        if n != step
        else f"<strong>{ESC(label)}</strong>"
        for n, label in enumerate(labels)
    )
    intro = f"<section><p>{i18n.t('Viaje ficticio de Filipinas')}</p><h2>{ESC(labels[step])}</h2><nav>{controls}</nav>"
    if step >= 3:
        intro += ("<p>" + i18n.t("El grupo de Alex tiene 25 minutos entre el ferry y el cierre de equipaje. "
                                 "El vuelo de Luz sigue a las 15:40.") + "</p>")
    intro += (f'<p><a href="/demo/billete-ferry.pdf">{i18n.t("Abrir el billete de ferry de ejemplo")}</a>'
              f' · <a href="/">{i18n.t("Volver a TripPanel")}</a></p></section>')
    return "".join(iter_itinerary_html(view, fonts=True)).replace("<ul>", intro + "<ul>", 1)


def database_ready(path):
    # Keep the probe cheap while another connection writes tickets in WAL mode.
    try:
        with closing(store.connect(path, existing=True, timeout=0.25)) as db:
            recovery.check_core_schema(db)
            db.execute("SELECT 1 FROM trips LIMIT 1").fetchone()
            return True
    except (sqlite3.Error, OSError):
        return False


class TripServer(ThreadingHTTPServer):
    # La portada abre varias conexiones para sus scripts, hojas de estilo y fuentes.
    request_queue_size = max(64, ThreadingHTTPServer.request_queue_size)


class Handler(BaseHTTPRequestHandler):
    lang = i18n.DEFAULT

    def log_message(self, fmt, *args):
        # Shared links are bearer credentials and must stay out of access logs.
        pass

    def send(self, status, body, mime, filename=None):
        if isinstance(body, io.IOBase):
            size = body.seek(0, io.SEEK_END)
            body.seek(0)
            self.response_head(status, size, mime, filename)
            shutil.copyfileobj(body, self.wfile)
            return
        if isinstance(body, str):
            body = body.encode()
        self.response_head(status, len(body), mime, filename)
        self.wfile.write(body)

    def response_head(self, status, size, mime, filename):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if self.path == "/mcp" and status == 401:
            challenge = 'Bearer realm="TripPanel"'
            if getattr(self.server, "mcp_clients", None):
                challenge += f', resource_metadata="{mcp_oauth.origin(self)}{mcp_oauth.RESOURCE}", scope="read"'
            self.send_header("WWW-Authenticate", challenge)
        if status == 405:
            self.send_header("Allow", "POST")
        street_map = getattr(self.server, "street_map", None)
        image_origins = " " + street_map["origin"] if street_map and urlsplit(self.path).path == "/" else ""
        self.send_header(
            "Content-Security-Policy",
            f"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'; worker-src 'self'; manifest-src 'self'; img-src 'self' data:{image_origins}; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
        )
        if filename:
            self.send_header(
                "Content-Disposition", f'attachment; filename="{filename}"'
            )
        if getattr(self, "new_token", None):
            self.send_header(
                "Set-Cookie",
                f"tp_session={self.new_token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000",
            )
        for name, value in getattr(self, "response_headers", []):
            self.send_header(name, value)
        self.end_headers()

    @property
    def provider(self):
        return getattr(self.server, "provider", None)

    def cookie_value(self, name):
        jar = SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie", ""))
        except CookieError:
            return ""
        return jar[name].value if name in jar else ""

    def account_cookie(self, name, token, ttl):
        cfg = self.provider.cfg
        secure = "; Secure" if cfg.origin.startswith("https://") else ""
        self.response_headers.append(
            (
                "Set-Cookie",
                f"{cfg.cookie(name)}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={ttl}{secure}",
            )
        )

    def check_origin(self):
        value = self.headers.get("Origin")
        if self.provider:
            if value is not None and value != self.provider.cfg.origin:
                raise store.Problem(403, "Origen no permitido.")
        elif value and urlsplit(value).netloc != self.headers.get("Host"):
            raise store.Problem(403, "Origen no permitido.")

    def account_route(self, db, path, write):
        provider = self.provider
        if not provider:
            raise store.Problem(404, "Account no está configurado.")
        cfg = provider.cfg
        if write and path == "/api/auth/login":
            data = self.body()
            invite = store.field(data, "invite", limit=100)
            if invite and not re.fullmatch(r"[a-zA-Z0-9_-]{16,100}", invite):
                raise store.Problem(400, "Invitación no válida.")
            continuation = "/"
            if invite:
                continuation = "/#invite=" + invite
            elif data.get("create") is True:
                continuation = "/?crear=1"
            else:
                trip = store.field(data, "trip", limit=100)
                if trip:
                    if not re.fullmatch(r"[a-zA-Z0-9_-]+", trip):
                        raise store.Problem(400, "Identificador de viaje no válido.")
                    continuation = "/?viaje=" + trip
                    if data.get("view") == "cambios" or data.get("changes") is True:
                        continuation += "&vista=cambios"
                    elif data.get("view") == "viaje":
                        continuation += "&vista=viaje"
            url, browser = provider.start(db, continuation)
            db.commit()
            self.account_cookie("login", browser, 600)
            self.send(200, json.dumps({"url": url}), "application/json")
            return
        if not write and path == identity.CALLBACK:
            params = parse_qs(urlsplit(self.path).query, max_num_fields=16)
            if len(params.get("state", [])) != 1 or len(params.get("code", [])) > 1:
                raise store.Problem(400, "Respuesta de acceso no válida.")
            result = provider.finish(
                db,
                params["state"][0],
                self.cookie_value(cfg.cookie("login")),
                params.get("code", [""])[0] if "error" not in params else "",
            )
            if "assistant" in result:
                destination = mcp_oauth.complete(db, self, result)
            else:
                destination = result["continuation"]
                self.account_cookie("account", result["token"], result["ttl"])
            db.commit()
            self.account_cookie("login", "", 0)
            self.response_headers.append(("Location", destination))
            self.send(303, "", "text/plain")
            return
        if write and path == "/api/auth/logout":
            self.body()
            token = self.cookie_value(cfg.cookie("account"))
            db.execute(
                "DELETE FROM account_sessions WHERE token=? AND binding=?",
                (store.digest(token), cfg.binding),
            )
            pending = self.cookie_value(cfg.cookie("login"))
            db.execute(
                "DELETE FROM login_attempts WHERE browser=? AND binding=?",
                (store.digest(pending), cfg.binding),
            )
            db.commit()
            self.account_cookie("login", "", 0)
            self.account_cookie("account", "", 0)
            self.send(200, "{}", "application/json")
            return
        if write and path == "/api/auth/backchannel":
            if self.headers.get_content_type() != "application/x-www-form-urlencoded":
                raise store.Problem(415, "Se requiere un aviso de Account.")
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 65536:
                    raise ValueError()
                form = parse_qs(
                    self.rfile.read(length).decode("ascii"), max_num_fields=2
                )
                if len(form.get("logout_token", [])) != 1:
                    raise ValueError()
            except (ValueError, UnicodeError):
                raise store.Problem(400, "Aviso de cierre no válido.")
            provider.backchannel(db, form["logout_token"][0])
            db.commit()
            self.send(200, "{}", "application/json")
            return
        raise store.Problem(404, "Ruta de acceso desconocida.")

    def session(self, db, create=False):
        if self.provider:
            cfg = self.provider.cfg
            token = self.cookie_value(cfg.cookie("account"))
            row = (
                db.execute(
                    "SELECT principal FROM account_sessions WHERE token=? AND binding=? AND expires>unixepoch()",
                    (store.digest(token), cfg.binding),
                ).fetchone()
                if token
                else None
            )
            if row:
                return row["principal"]
            if create:
                return None
            raise store.Problem(401, "Inicia sesión con KaiCorp Account.")
        item = self.cookie_value("tp_session")
        sid = store.digest(item) if item else ""
        if sid and db.execute("SELECT 1 FROM sessions WHERE id=?", (sid,)).fetchone():
            if create:
                self.new_token = item
            return sid
        if not create:
            raise store.Problem(401, "Abre TripPanel para iniciar una sesión local.")
        self.new_token = store.key()
        sid = store.digest(self.new_token)
        db.execute("INSERT INTO sessions VALUES(?)", (sid,))
        return sid

    def body(self):
        self.check_origin()
        if self.headers.get_content_type() != "application/json":
            raise store.Problem(415, "Se requiere JSON.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 6 * 1024 * 1024:
                raise store.Problem(413, "Petición vacía o demasiado grande.")
            data = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeError):
            raise store.Problem(400, "JSON no válido.")
        if not isinstance(data, dict):
            raise store.Problem(400, "Se requiere un objeto JSON.")
        return data

    def send_asset(self, path):
        if path == "/":
            page = i18n.index((ROOT / "web" / "index.html").read_text(encoding="utf-8"), self.lang)
            if getattr(self.server, "house_links", False):
                page = house_links(page, self.lang)
            return self.send(200, page, "text/html; charset=utf-8")
        file, mime = ASSETS[path]
        content_type = mime if mime.startswith(("image/", "font/")) else mime + "; charset=utf-8"
        self.send(200, (ROOT / "web" / file).read_bytes(), content_type)

    def route(self, db, path, data, downloads):
        write = data is not None
        parts = path.strip("/").split("/")
        if not write:
            if path == "/demo":
                step = parse_qs(urlsplit(self.path).query).get("paso", ["0"])[0]
                if step not in ("0", "1", "2", "3", "4"):
                    raise store.Problem(400, "Paso no válido.")
                return public_example(int(step), i18n.current()), "text/html; charset=utf-8", None
            if path == "/demo/billete-ferry.pdf":
                return (
                    (store.FIXTURES / "billete-ferry.pdf").read_bytes(),
                    "application/pdf",
                    i18n.t("ejemplo-ferry.pdf"),
                )
            if (
                len(parts) in (2, 3)
                and parts[0] == "s"
                and (len(parts) == 2 or parts[2] == "calendar.ics")
            ):
                row = db.execute(
                    "SELECT id FROM trips WHERE share=?", (parts[1],)
                ).fetchone()
                if not row:
                    raise store.Problem(404, "El enlace no está disponible.")
                if len(parts) == 3:
                    return calendar(store.trip_view(db, row["id"])), "text/calendar; charset=utf-8", None
                return shared_summary(db, row["id"], public=True)
        if parts[:1] != ["api"]:
            raise store.Problem(404, "Página no disponible.")
        bootstrap = write and path == "/api/session"
        sid = self.session(db, create=bootstrap)
        session_info = {}
        if path == "/api/session" and self.provider and sid:
            token = self.cookie_value(self.provider.cfg.cookie("account"))
            session_info["viewSession"] = store.digest("view-session:" + token)
            if not write:
                return session_info
        if bootstrap:
            trips = [
                dict(r, owner=bool(r["owner"]))
                for r in db.execute(
                    """SELECT t.id,t.title,t.day AS date,t.zone AS timezone,t.owner=m.id AS owner,m.role
                    FROM trips t JOIN members m ON m.trip=t.id WHERE m.session=? ORDER BY t.rowid DESC""",
                    (sid,),
                )
            ]
            return {
                **session_info,
                "trips": trips,
                "mode": "account" if self.provider else "local",
                "authenticated": bool(sid),
                "accountUrl": self.provider.cfg.account_url if self.provider else "",
            }
        if not write and path == "/api/flight-history":
            try:
                filters = parse_qs(urlsplit(self.path).query, max_num_fields=3, keep_blank_values=True)
            except ValueError:
                raise store.Problem(400, "Demasiados filtros de historial.")
            return flight_history.history(db, sid, filters)
        if write and path in ("/api/demo", "/api/trips"):
            return {"id": store.create_trip(db, sid, data, demo=path == "/api/demo")}
        if write and path == "/api/join":
            return {
                "id": store.join(db, sid, store.field(data, "token", required=True))
            }
        if parts[:2] == ["api", "credentials"]:
            return self.credential_route(db, sid, parts[2:], data)
        if len(parts) < 3 or parts[:2] != ["api", "trips"]:
            raise store.Problem(404, "Ruta desconocida.")
        trip = parts[2]
        member = store.get_member(db, trip, sid)
        action = parts[3:]
        if len(action) >= 3 and action[0] == "bookings" and action[2] == "wallet":
            if not write:
                return wallet.read(db, trip, member, action[1], action[3:])
            if len(action) == 3:
                return wallet.save(db, trip, member, action[1], data, self.session)
            raise store.Problem(404, "Pase no disponible.")
        if write and len(action) == 3 and action[0] == "bookings" and action[2] == "flight-outcome":
            return flight_history.record(db, trip, member, action[1], data)
        if action[:1] == ["notes"]:
            if len(action) == 1 and not write:
                query = parse_qs(urlsplit(self.path).query)
                return notes.page(db, trip, member, query.get("before", [None])[0], query.get("day", [None])[0])
            if len(action) == 2:
                if write:
                    return notes.save(db, trip, member, action[1], data)
                return notes.read(db, trip, member, action[1])
            if write and len(action) == 3 and action[2] in ("remove", "text"):
                return notes.save(db, trip, member, action[1], data, action=action[2])
        if write and len(action) == 2 and action[0] == "duplicate":
            return trip_copy.duplicate(db, trip, member, action[1], data)
        if action[:1] == ["checklist-templates"]:
            if not write and len(action) == 1:
                return trip_copy.templates(db, trip, member)
            if len(action) == 2 and write:
                return trip_copy.save_template(db, trip, member, action[1], data)
            if len(action) == 2 and not write:
                return trip_copy.use_template(db, trip, member, action[1], "preview")
            if len(action) == 3 and write and action[2] in ("apply", "remove"):
                return trip_copy.use_template(db, trip, member, action[1], action[2])
        if write and len(action) == 3 and action[0] == "planned" and action[2] in ("confirm", "discard"):
            return trip_copy.resolve_planned(db, trip, member, action[1], data, discard=action[2] == "discard")
        if write and action[:1] == ["costs"]:
            if len(action) == 2 or (len(action) == 3 and action[2] == "remove"):
                return costs.save(db, trip, member, action[1], data, remove=len(action) == 3)
        if write and action[:1] == ["checklist"]:
            if action[1:] in (["review"], ["reconcile"]):
                return checklist.reconcile(db, trip, member, data, preview=action[1] == "review")
            if len(action) == 2:
                return checklist.save(db, trip, member, action[1], data)
            if len(action) == 3 and action[2] == "remove":
                return checklist.save(db, trip, member, action[1], data, remove=True)
            if len(action) == 3 and action[2] == "status":
                return checklist.set_done(db, trip, member, action[1], data)
        if (
            write
            and len(action) == 3
            and action[0] == "bookings"
            and action[2] == "place"
        ):
            return planning.save_place(db, trip, member, action[1], data)
        if write and action in (["ideas", "review"], ["ideas", "apply"]):
            return idea_changes.reconcile(db, trip, member, data, apply=action[1] == "apply")
        if write and len(action) == 3 and action[0] == "ideas" and action[2] == "vote":
            return planning.vote(db, trip, member, action[1], data)
        if (
            write
            and action[:1] == ["ideas"]
            and (len(action) == 2 or (len(action) == 3 and action[2] == "remove"))
        ):
            return planning.save_idea(
                db, trip, member, action[1], data, remove=len(action) == 3
            )
        if write and action == ["device-push"]:
            cfg = self.provider.cfg if self.provider else None
            token = store.digest(self.cookie_value(cfg.cookie("account"))) if cfg else None
            return device_push.settings(db, trip, member, notifications.binding(cfg), token,
                                        getattr(self.server, "push", None), data)
        if action == ["notifications"]:
            cfg = self.provider.cfg if self.provider else None
            smtp = getattr(self.server, "smtp", None)
            if write:
                return notifications.update(db, trip, member, cfg, smtp, data)
            return notifications.settings(db, trip, member, cfg, smtp)
        if action[:1] == ["import-batches"]:
            return i18n.server_texts(self.lang, import_batches.route(db, trip, member, action[1:], data, urlsplit(self.path).query))
        if action == ["pending-imports"] and not write:
            page = import_batches.page_number(urlsplit(self.path).query)
            entries, more = store.pending_imports(db, trip, member, page)
            return {"entries": i18n.server_texts(self.lang, entries), "more": more}
        if action == ["pastes"] and write:
            return capture.paste(db, trip, member, data)
        if action == ["migrations"] and write:
            return i18n.server_texts(self.lang, migration.review_file(db, trip, member, data))
        if len(action) in (2, 3) and action[0] == "pastes":
            row = capture.pasted_draft(db, trip, member, action[1])
            if len(action) == 2 and not write:
                return i18n.server_texts(self.lang, migration.review_draft(db, trip, row))
            if action[2:] == ["confirm"] and write:
                return {"id": capture.confirm_paste(db, trip, member, row, data)}
            if action[2:] == ["discard"] and write and not row["booking"]:
                db.execute("DELETE FROM pasted_sources WHERE id=?", (row["id"],))
                return {}
            raise store.Problem(404, "Importación no disponible.")
        if len(action) == 3 and action[0] == "bookings" and action[2] == "source" and not write:
            return capture.pasted_evidence(db, trip, member, action[1])
        if action[:1] == ["mail"]:
            if action == ["mail"] and not write:
                result = inbound.inbox(db, trip, member)
                result["imap"] = imap_mail.settings(db, trip, member, getattr(self.server, "imap", None),
                                                    self.provider.cfg if self.provider else None)
                return result
            if action == ["mail", "import"] and write:
                return inbound.upload(db, trip, member, data.get("file"), alert=data.get("alert"))
            if action == ["mail", "imap"]:
                return imap_mail.route(db, trip, member, getattr(self.server, "imap", None),
                                       self.provider.cfg if self.provider else None, data, self.session)
            if action == ["mail", "address"] and write:
                if not isinstance(data.get("enabled"), bool):
                    raise store.Problem(400, "Indica si quieres activar la dirección.")
                return inbound.set_mailbox(db, trip, member, data["enabled"])
            if len(action) >= 2:
                row = inbound.receipt(db, trip, member, action[1])
                if len(action) == 2 and not write:
                    return inbound.receipt_view(db, row)
                if action[2:] == ["draft"] and not write:
                    index = parse_qs(urlsplit(self.path).query).get("file", [""])[0]
                    return inbound.draft(db, row, index)
                if len(action) == 4 and action[2] == "files" and not write:
                    f = inbound.selected_file(db, row, action[3])
                    return (
                        f["content"],
                        capture.FORMATS[f["ext"]],
                        "billete." + f["ext"],
                    )
                if action[2:] == ["confirm"] and write:
                    return {"id": inbound.confirm(db, trip, member, row, data)}
                if action[2:] == ["discard"] and write:
                    return inbound.discard(db, row)
                if action[2:] == ["link"] and write:
                    return inbound.link(
                        db,
                        trip,
                        member,
                        row,
                        store.field(data, "booking", required=True),
                    )
        if len(action) == 2 and action[0] == "mail-rule":
            return inbound.rule(
                db,
                trip,
                member,
                action[1],
                store.field(data, "sender", limit=254) if write else None,
            )
        if not write:
            if not action:
                first_drafts = parse_qs(urlsplit(self.path).query).get("drafts") == ["first"]
                view = store.trip_view(db, trip, member, first_drafts=first_drafts)
                agenda = offline_agenda(db, trip, member, view)
                return {
                    **view,
                    # Same key, so the order of the JSON does not change.
                    "imports": i18n.server_texts(self.lang, view["imports"]),
                    "planned": agenda["planned"],
                    "offlineCopy": agenda["offlineCopy"],
                    "gaps": planning.itinerary_gaps(view["bookings"]),
                    "bookingInstants": store.booking_instants(view["bookings"], member["id"], view["timezone"]),
                    "proposalInstants": store.proposal_instants(view),
                    "connections": i18n.server_texts(self.lang, agenda["connections"]),
                    "checklist": agenda["checklist"],
                    "costs": costs.view(db, trip, member),
                    "routingAvailable": getattr(self.server, "router", None) is not None,
                    "streetMap": getattr(self.server, "street_map", None),
                    "channels": {
                        "email": bool(getattr(self.server, "smtp", None)),
                        "push": bool(getattr(self.server, "push", None)),
                        "forwarding": bool(inbound.domain()),
                        "imap": bool(getattr(self.server, "imap", None)),
                    },
                    **planning.member_view(db, trip, member),
                }
            if len(action) == 4 and action[0] == "connections" and action[3] == "driving":
                planning.check_writer(member)
                router = getattr(self.server, "router", None)
                if router is None:
                    raise store.Problem(503, "El motor de rutas no está configurado.")
                view = store.trip_view(db, trip, member)
                permitted = planning.connections(db, view, member)
                arriving, departing = action[1:3]
                if not any(c["arriving"] == arriving and c["departing"] == departing for c in permitted):
                    raise store.Problem(404, "Conexión no disponible.")
                places = planning.member_view(db, trip, member)["places"]
                origin = places.get(arriving, {}).get("to", {})
                destination = places.get(departing, {}).get("from", {})
                if any(p.get("lat") is None or p.get("lon") is None for p in (origin, destination)):
                    raise store.Problem(422, "Ubica ambas paradas en el mapa del viaje.")
                db.commit()
                return router.driving(origin, destination)
            if action == ["share", "preview"]:
                store.owner_only(db, trip, member)
                return shared_summary(db, trip)
            if action == ["credentials"]:
                return self.list_credentials(db, member["session"], member)
            if len(action) == 2 and action[0] == "imports":
                return capture.draft_view(
                    capture.get_draft(db, trip, member, action[1])
                )
            if len(action) == 2 and action[0] == "documents":
                row = store.document(db, trip, member, action[1])
                ext = row["name"].rsplit(".", 1)[-1]
                mode = "inline" if urlsplit(self.path).query == "open=1" else "attachment"
                disposition = f'{mode}; filename="billete.{ext}"'
                if action[1].startswith("doc."):
                    disposition += "; filename*=UTF-8''" + quote(row["name"], safe="")
                self.response_headers.append(("Content-Disposition", disposition))
                return row["content"], capture.FORMATS[ext], None
            if len(action) == 3 and action[0] == "imports" and action[2] == "document":
                row = capture.get_draft(db, trip, member, action[1])
                if row["booking"]:
                    raise store.Problem(404, "El original ya está en la reserva.")
                return (
                    row["content"],
                    capture.FORMATS[row["ext"]],
                    "original." + row["ext"],
                )
            if action == ["itinerary.pdf"]:
                query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
                scope = query.get("scope", ["group"])
                details = query.get("private", ["0"])
                if scope not in (["mine"], ["group"]) or details not in (["0"], ["1"]):
                    raise store.Problem(400, "Selección de itinerario no válida.")
                view = store.trip_view(db, trip, member)
                connections = planning.connections(db, view, member) if scope == ["mine"] else ()
                db.commit()
                document = print_html(view, scope[0], details == ["1"], connections)
                return render_pdf(document), "application/pdf", i18n.t("itinerario.pdf")
            if action in (["offline"], ["offline.zip"], ["export.zip"]):
                query = parse_qs(urlsplit(self.path).query)
                selected = query.get("doc", [])
                include_places = query.get("map") == ["1"]
                note_scope = query.get("notes", ["none"])
                if len(note_scope) != 1 or note_scope[0] not in ("none", "personal", "shared", "all"):
                    raise store.Problem(400, "Selecciona las notas que quieres incluir.")
                scope = query.get("costs", ["none"])
                if len(scope) != 1 or scope[0] not in ("none", "personal", "shared", "all"):
                    raise store.Problem(400, "Selecciona los costes que quieres incluir.")
                cost_data = costs.view(db, trip, member, scope[0]) if scope != ["none"] else None
                directory = store.Path(self.server.db_path).parent
                try:
                    if action == ["export.zip"]:
                        output = downloads.enter_context(tempfile.TemporaryFile(dir=directory))
                        write_trip_zip(output, db, trip, member, selected, include_places, cost_data, note_scope[0])
                        mime, filename = "application/zip", i18n.t("viaje.zip")
                    else:
                        ideas = query.get("ideas", ["none"])
                        if len(ideas) != 1 or ideas[0] not in ("none", "personal", "shared", "all"):
                            raise store.Problem(400, "Selecciona las ideas que quieres incluir.")
                        schedule = query.get("schedule", ["0"])
                        if schedule not in (["0"], ["1"]):
                            raise store.Problem(400, "Selección de horarios no válida.")
                        guide = query.get("guide", ["0"])
                        if guide not in (["0"], ["1"]):
                            raise store.Problem(400, "Selección de guía no válida.")
                        as_folder = action == ["offline.zip"]
                        if as_folder:
                            output = downloads.enter_context(tempfile.TemporaryFile(dir=directory))
                            mime, filename = "application/zip", i18n.t("viaje-sin-conexion.zip")
                        else:
                            output = downloads.enter_context(tempfile.SpooledTemporaryFile(max_size=128 * 1024, dir=directory))
                            mime, filename = "text/html; charset=utf-8", i18n.t("viaje.html")
                        version = write_trip_html(output, db, trip, member, selected, include_places, cost_data, note_scope[0],
                                                  ideas[0], edit_schedule=schedule == ["1"], include_guide=guide == ["1"],
                                                  as_folder=as_folder, instructions=query.get("instructions") == ["1"])
                    output.flush()
                    # La descarga nativa puede ser grande. Se acusa la generación, nunca el guardado en disco.
                    receipt = query.get("receipt", [""])[0]
                    if action != ["export.zip"] and re.fullmatch("[a-f0-9]{32}", receipt):
                        generated = datetime.now(timezone.utc)
                        stamp = int(generated.timestamp() * 1000)
                        if action == ["offline.zip"]:
                            filename = filename.removesuffix(".zip") + generated.strftime("-%Y%m%d-%H%M%SZ.zip")
                        secure = "; Secure" if self.provider and self.provider.cfg.origin.startswith("https://") else ""
                        self.response_headers.append(("Set-Cookie",
                            f"tp_copy={receipt}.{stamp}.{version}; Path=/; Max-Age=60; SameSite=Strict{secure}"))
                    return output, mime, filename
                except OSError as exc:
                    if exc.errno in (errno.ENOSPC, errno.EDQUOT):
                        raise store.Problem(507, "Espacio insuficiente para generar la exportación.") from exc
                    raise
        elif action == ["day-route", "driving"]:
            points = planning.route_points(db, trip, member, data)
            router = getattr(self.server, "router", None)
            if router is None:
                raise store.Problem(503, "El motor de rutas no está configurado.")
            db.commit()
            return router.duration_table(points)
        elif action == ["documents"]:
            return booking_documents.put(db, trip, member, data)
        elif action == ["connection-estimate"]:
            return planning.save_estimate(db, trip, member, data)
        elif action == ["ticket-times"]:
            planning.check_writer(member)
            return store.convert_ticket_times(db, trip, data)
        elif action == ["bookings"]:
            first = store.new_booking(db, trip, member, data)
            return {"id": first, "legIds": store.leg_ids(db, trip, first)} if data.get("additionalLegs") else {"id": first}
        elif action == ["credentials"]:
            label, scopes = assistant_api.requested(data, assistant_api.GRANTS[member["role"]])
            return self.issue_credential(db, member["session"], trip, label, scopes)
        elif len(action) == 3 and action[0] == "credentials" and action[2] == "token":
            return assistant_api.collect(db, member["session"], action[1], trip)
        elif len(action) == 3 and action[0] == "credentials" and action[2] == "revoke":
            row = assistant_api.revoke(db, member["session"], action[1], trip)
            db.commit()
            assistant_api.close(self.provider, row)
            return {}
        elif action == ["imports"]:
            return capture.preview(db, trip, member, data.get("file"))
        elif len(action) == 3 and action[0] == "imports":
            row = capture.get_draft(db, trip, member, action[1])
            if action[2] == "confirm":
                return {"id": capture.confirm(db, trip, member, row, data)}
            if action[2] == "discard" and not row["booking"]:
                db.execute("DELETE FROM imports WHERE id=?", (row["id"],))
                return {}
        elif action in (["proposals", "review"], ["proposals", "submit"]):
            return booking_changes.reconcile(db, trip, member, data, submit=action[1] == "submit")
        elif action == ["booking-changes"]:
            return reservation_review.propose(db, trip, member, data)
        elif len(action) == 3 and action[0] == "changes" and action[2] == "decline":
            return reservation_review.decline(db, trip, member, action[1])
        elif action == ["proposals"]:
            store.propose(db, trip, member, data)
            return {}
        elif action == ["invite"]:
            return {"token": store.invitation(db, trip, member, data)}
        elif action == ["share"]:
            store.owner_only(db, trip, member)
            token = None if data.get("revoke") is True else store.key()
            db.execute("UPDATE trips SET share=? WHERE id=?", (token, trip))
            return {"share": token}
        elif action == ["settings"]:
            return store.update_trip(db, trip, member, data)
        elif action == ["delete"]:
            grants = db.execute(
                "SELECT * FROM assistant_credentials WHERE trip=? AND sealed IS NOT NULL", (trip,)
            ).fetchall()
            store.delete_trip(db, trip, member, data.get("title"))
            db.commit()
            for row in grants:
                assistant_api.close(self.provider, row)
            return {}
        elif len(action) == 2 and action[0] == "replay":
            store.import_demo_message(db, trip, member, action[1])
            return {}
        elif len(action) == 3 and action[0] == "changes" and action[2] == "approve":
            return store.approve(db, trip, member, action[1], confirm_booking=data.get("confirmBooking")) or {}
        raise store.Problem(404, "Ruta desconocida.")

    def issue_credential(self, db, principal, trip, label, scopes):
        if not self.provider:
            return assistant_api.issue(db, principal, trip, label, scopes)
        # Account accredits the delegated access again; the callback stores the credential.
        db.commit()
        url, browser = self.provider.start(
            db, "/?viaje=" + trip if trip else "/", assistant=(principal, trip, label, scopes)
        )
        self.account_cookie("login", browser, 600)
        return {"url": url}

    def list_credentials(self, db, principal, member=None):
        trip = member["trip"] if member else None
        clients = getattr(self.server, "mcp_clients", None) or {}
        binding = self.provider.cfg.binding if self.provider else "local"
        items = assistant_api.connections(db, principal, binding, trip=trip, clients=clients,
                                          resource=mcp_oauth.origin(self) + "/mcp" if clients else None)
        response = {"credentials": items, **({"oauth": True, "clients": sorted(clients)} if clients else {})}
        if member:
            # Conserva la lista histórica de claves exclusivas de este viaje.
            response["credentials"] = [item for item in items if not item.get("accountWide")]
            response["accountCredentials"] = [item for item in items if item.get("accountWide")]
            response["tripTitle"] = db.execute("SELECT title FROM trips WHERE id=?", (trip,)).fetchone()[0]
            response["role"] = member["role"]
        return response

    def credential_route(self, db, principal, action, data):
        """Credenciales de la persona: las de todos sus viajes y las de cada viaje."""
        if data is None and not action:
            return self.list_credentials(db, principal)
        if data is not None and not action:
            label, scopes = assistant_api.requested(data, assistant_api.SCOPES)
            return self.issue_credential(db, principal, None, label, scopes)
        if data is not None and len(action) == 2 and action[1] == "token":
            return assistant_api.collect(db, principal, action[0])
        if data is not None and len(action) == 2 and action[1] == "revoke":
            row = assistant_api.revoke(db, principal, action[0])
            db.commit()
            assistant_api.close(self.provider, row)
            return {}
        raise store.Problem(404, "Ruta desconocida.")

    def handle_request(self, write):
        try:
            self.response_headers = []
            path = urlsplit(self.path).path
            self.lang = i18n.pick(self.cookie_value(i18n.COOKIE))
            chosen = i18n.requested(urlsplit(self.path).query) if not write else None
            # ?lang= se atiende en la portada y en el resumen compartido, que guardan la
            # elección, y en su calendario, que la piden apps sin cookie.
            shared = re.fullmatch(r"/s/[^/]+(/calendar\.ics)?", path)
            if chosen and (path == "/" or shared):
                self.lang = chosen
                if not (shared and shared.group(1)):
                    secure = bool(self.provider) and self.provider.cfg.origin.startswith("https://")
                    self.response_headers.append(("Set-Cookie", i18n.cookie(chosen, secure)))
            host = self.headers.get("Host", "")
            loopback = re.fullmatch(
                r"(localhost|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?", host, re.IGNORECASE
            )
            if self.provider:
                if host.lower() != urlsplit(
                    self.provider.cfg.origin
                ).netloc.lower() and not (
                    loopback and path == "/healthz" and not write
                ):
                    raise store.Problem(
                        403, "Usa el origen configurado para TripPanel."
                    )
            elif not loopback:
                raise store.Problem(403, "Usa la dirección local de TripPanel.")
            # Los recursos públicos de la interfaz no necesitan una transacción por archivo.
            if not write and path in ASSETS:
                return self.send_asset(path)
            if path == "/healthz" and not write:
                ready = database_ready(self.server.db_path)
                self.send(200 if ready else 503, json.dumps({"status": "ok" if ready else "unavailable"}), "application/json")
                return
            try:
                connection = store.connect(self.server.db_path, existing=True)
            except sqlite3.Error as exc:
                raise store.Problem(503, "El almacén de viajes no está disponible.") from exc
            with ExitStack() as downloads, closing(connection) as db:
                if path in mcp_oauth.PATHS and getattr(self.server, "mcp_clients", None):
                    return mcp_oauth.route(self, db, path, write)
                if path.startswith("/api/auth/"):
                    self.account_route(db, path, write)
                    return
                if write and re.fullmatch(r"api/trips/[^/]+/(?:documents|import-batches/[^/]+/[0-9]{1,2}|bookings/[^/]+/wallet)", path.strip("/")):
                    if not import_batches.UPLOAD_SLOTS.acquire(blocking=False):
                        raise store.Problem(429, "Hay otros archivos en proceso. Puedes continuar el envío en un momento.")
                    downloads.callback(import_batches.UPLOAD_SLOTS.release)
                data = self.body() if write else None
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                if path == "/mcp":
                    self.check_origin()
                    grant = assistant_api.authenticate(
                        db,
                        self.headers.get("Authorization", ""),
                        self.provider,
                        write=write,
                    )
                    if self.headers.get("Authorization", "").partition(" ")[2].startswith("tpo_"):
                        mcp_oauth.check_resource(db, self, grant.id)
                    if not write:
                        raise store.Problem(
                            405, "Este servicio MCP recibe solicitudes por POST."
                        )
                    version = self.headers.get("MCP-Protocol-Version")
                    if version is not None and version not in assistant_api.VERSIONS:
                        raise store.Problem(400, "Versión de protocolo no admitida.")
                    accept = self.headers.get("Accept", "")
                    if (
                        "application/json" not in accept
                        or "text/event-stream" not in accept
                    ):
                        raise store.Problem(
                            406, "El cliente debe aceptar JSON y eventos de servidor."
                        )
                    status, result = assistant_api.rpc(db, grant, data)
                    db.commit()
                    for row in grant.closing:
                        assistant_api.close(self.provider, row)
                    self.send(
                        status,
                        "" if result is None else json.dumps(result),
                        "application/json",
                    )
                    return
                with i18n.using(self.lang):
                    result = self.route(db, path, data, downloads)
                db.commit()
                if isinstance(result, tuple):
                    self.send(200, *result)
                else:
                    self.send(200, json.dumps(result), "application/json")
        except store.Problem as exc:
            if urlsplit(self.path).path == identity.CALLBACK:
                self.send(
                    exc.status,
                    f'<!doctype html><html lang="{self.lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{i18n.tr(self.lang, "Acceso a TripPanel")}</title><main><h1>{i18n.tr(self.lang, "Acceso a TripPanel")}</h1><p>'
                    + ESC(i18n.problem(self.lang, exc))
                    + f'</p><a href="/">{i18n.tr(self.lang, "Volver a TripPanel")}</a></main></html>',
                    "text/html; charset=utf-8",
                )
            else:
                payload = {"error": i18n.problem(self.lang, exc)}
                if isinstance(exc, reservation_review.DuplicateBooking):
                    payload["review"] = exc.review
                self.send(
                    exc.status,
                    json.dumps(payload),
                    "application/json",
                )
        except (BrokenPipeError, ConnectionResetError):
            return
        except Exception:
            LOG.exception("Error al procesar una petición")
            self.send(
                500,
                json.dumps({"error": i18n.tr(self.lang, "No se pudo completar la operación.")}),
                "application/json",
            )

    def do_GET(self):
        self.handle_request(False)

    def do_POST(self):
        self.handle_request(True)


def serve(path, port, listen="127.0.0.1", *, stopping=None):
    cfg = identity.Config.environment()
    provider = identity.Provider(cfg) if cfg else None
    imap = imap_mail.Config.environment()
    smtp = notifications.SMTPConfig.environment()
    push = device_push.Config.environment()
    router = routing.Router.environment()
    street_map = street_map_config()
    house = house_links_config(cfg)
    setting = os.environ.get("TRIPPANEL_REQUIRE_EXISTING_DB", "0")
    if setting not in ("0", "1"):
        raise ValueError("TRIPPANEL_REQUIRE_EXISTING_DB debe valer 0 o 1.")
    require_existing = setting == "1"
    if not require_existing:
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(store.connect(path, existing=require_existing)) as db:
        if require_existing:
            recovery.check_core_schema(db)
        store.initialize(db)
    with TripServer((listen, port), Handler) as server:
        server.daemon_threads = False  # Finish accepted requests when the listening socket closes.
        server.router = router
        server.street_map = street_map
        server.house_links = house
        server.db_path = path
        server.provider = provider
        server.mcp_clients = mcp_oauth.registrations()
        server.smtp = smtp
        server.imap = imap
        server.push = push
        print(f"TripPanel en http://{listen}:{server.server_port}", flush=True)
        worker = notifications.start(path, smtp, cfg, push) if smtp or push else None
        mail_worker = imap_mail.start(path, imap, cfg) if imap else None
        try:
            if stopping is None:
                server.serve_forever()
            else:
                server.timeout = 0.5
                while not stopping.is_set():
                    server.handle_request()
        finally:
            workers = [running for running in (mail_worker, worker) if running]
            for stop, _ in workers:
                stop.set()
            for _, thread in workers:
                thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="TripPanel local")
    parser.add_argument(
        "--listen",
        default="127.0.0.1",
        choices=["127.0.0.1", "0.0.0.0"],
        help="Interfaz de escucha en este equipo o contenedor.",
    )
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument(
        "--db", type=store.Path, default=ROOT / ".data" / "trippanel.sqlite3"
    )
    args = parser.parse_args()
    stopping = threading.Event()
    signal.signal(signal.SIGTERM, lambda signum, frame: stopping.set())
    try:
        serve(args.db, args.port, args.listen, stopping=stopping)
    except sqlite3.Error as exc:
        parser.exit(1, f"No se pudo preparar la base de TripPanel. Comprueba el volumen y la copia disponible. {exc}\n")
