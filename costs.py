"""Costes declarados por los viajeros y totales exactos en cada moneda original."""

from datetime import date
from html import escape
import json
import re

import i18n
import planning
import store


CURRENCIES = json.loads((store.ROOT / "web" / "currencies.json").read_text(encoding="utf-8"))["digits"]
SCALE = 10_000


def parse_amount(value, digits):
    if not isinstance(value, str) or not re.fullmatch(r"-?[0-9]{1,14}([.,][0-9]{1,4})?", value.strip()):
        raise store.Problem(400, "Introduce el importe con coma o punto decimal y sin separador de miles.")
    text = value.strip().replace(",", ".")
    whole, _, fraction = text.lstrip("-").partition(".")
    if fraction[digits:].strip("0"):
        raise store.Problem(400, "La moneda seleccionada admite {digits} decimales.", digits=digits)
    units = int(whole) * SCALE + int(fraction.ljust(4, "0"))
    return -units if text.startswith("-") else units


def amount_text(units, digits):
    whole, fraction = divmod(abs(units), SCALE)
    amount = str(whole) + ("." + f"{fraction:04d}"[:digits] if digits else "")
    return "-" + amount if units < 0 else amount


def view(db, trip, member, scope="all"):
    entries = []
    sums = {"personal": {}, "shared": {}}
    query = """SELECT id,owner,name,day,booking,currency,units,digits,shared,version FROM costs
               WHERE trip=? AND deleted=0 AND (owner=? OR shared=1)"""
    args = [trip, member["id"]]
    if scope != "all":
        query += " AND shared=?"
        args.append(scope == "shared")
    for row in db.execute(query + " ORDER BY day,rowid", args):
        entry = dict(row)
        units, digits = entry.pop("units"), entry.pop("digits")
        entry["amount"] = amount_text(units, digits)
        entry["shared"] = bool(entry["shared"])
        entries.append(entry)
        group = sums["shared" if entry["shared"] else "personal"]
        code = entry["currency"]
        previous, precision = group.get(code, (0, 0))
        group[code] = previous + units, max(precision, digits)
    totals = {scope: {code: amount_text(*group[code]) for code in sorted(group)} for scope, group in sums.items()}
    return {"entries": entries, "totals": totals}


def save(db, trip, member, key, data, *, remove=False):
    planning.check_writer(member)
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,64}", key):
        raise store.Problem(400, "Identificador de coste no válido.")
    expected = planning.version(data)
    row = db.execute("SELECT * FROM costs WHERE trip=? AND id=?", (trip, key)).fetchone()
    if (row and row["owner"] != member["id"]) or (remove and not row):
        raise store.Problem(404, "Coste no disponible.")
    current = row["version"] if row else 0
    if row and row["deleted"]:
        if remove:
            return {"version": current}
        raise store.Problem(409, "Este coste ya se ha eliminado.")
    if not remove:
        name = store.field(data, "name", required=True)
        try:
            day = date.fromisoformat(store.field(data, "day", required=True)).isoformat()
        except ValueError:
            raise store.Problem(400, "Comprueba la fecha del coste.")
        code = store.field(data, "currency", required=True).upper()
        # Preserve the recorded precision when editing an older currency.
        digits = row["digits"] if row and code == row["currency"] else CURRENCIES.get(code)
        if digits is None:
            raise store.Problem(400, "Selecciona una moneda del catálogo.")
        units = parse_amount(data.get("amount"), digits)
        shared = data.get("shared")
        if type(shared) is not bool:
            raise store.Problem(400, "Indica si el coste es personal o compartido.")
        booking = (store.field(data, "booking") or None) if data.get("booking") is not None else None
        if booking:
            store.booking_row(db, trip, booking)
        values = (name, day, booking, code, units, digits, int(shared))
        if row and expected <= current and values == tuple(row[k] for k in ("name", "day", "booking", "currency", "units", "digits", "shared")):
            return {"version": current}
    if current != expected:
        raise store.Problem(409, "El coste ha cambiado. Revisa la versión actual.")
    if remove:
        db.execute("""UPDATE costs SET deleted=1,name='',booking=NULL,units=0,shared=0,version=version+1
                      WHERE trip=? AND id=?""", (trip, key))
    else:
        db.execute("""INSERT INTO costs(trip,id,owner,name,day,booking,currency,units,digits,shared,version)
                      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(trip,id) DO UPDATE SET
                      name=excluded.name,day=excluded.day,booking=excluded.booking,currency=excluded.currency,
                      units=excluded.units,digits=excluded.digits,shared=excluded.shared,version=excluded.version""",
                   (trip, key, member["id"], *values, current + 1))
    return {"version": current + 1}


def shown_amount(amount):
    """Importe de la copia sin conexión: coma decimal en español y punto en inglés, como la app."""
    return amount if i18n.current() == "en" else amount.replace(".", ",")


def offline_html(costs, members, bookings):
    if not costs["entries"]:
        return ""
    people = {p["id"]: p["name"] for p in members}
    result = []
    for scope, heading in (("personal", i18n.mark("Personales")), ("shared", i18n.mark("Compartidos"))):
        totals = costs["totals"][scope]
        if not totals:
            continue
        summary = " · ".join(shown_amount(amount) + " " + code for code, amount in totals.items())
        items = []
        for entry in costs["entries"]:
            if entry["shared"] != (scope == "shared"):
                continue
            amount = shown_amount(entry["amount"]) + " " + entry["currency"]
            details = " · ".join(filter(None, (entry["day"], people[entry["owner"]], bookings.get(entry["booking"]))))
            items.append(f'<li><strong>{escape(entry["name"])} · {escape(amount)}</strong><p>{escape(details)}</p></li>')
        result.append(f"<h3>{i18n.shown(heading)}</h3><p>{i18n.t('Total por moneda')} · {escape(summary)}</p>"
                      f"<ul>{''.join(items)}</ul>")
    return "<section><h2>" + i18n.t("Costes del viaje") + "</h2>" + "".join(result) + "</section>"
