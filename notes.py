"""Notas de viaje personales o compartidas, con edición por su autor."""

from datetime import date
from html import escape
import json
import re

import checklist
import i18n
import planning
import store


PAGE_SIZE = 25
BODY_LIMIT = 8000
VISIBLE = "trip=? AND deleted=0 AND (owner=? OR shared=1)"
SUMMARY = "id,owner,title,day,shared,version"


def visible(db, trip, member, *, before=None, day=None, summary=False, scope="all", oldest_first=False):
    fields = SUMMARY if summary else SUMMARY + ",body"
    query = f"SELECT {fields} FROM trip_notes WHERE {VISIBLE}"
    args = [trip, member["id"]]
    if scope != "all":
        query += " AND shared=?"
        args.append(scope == "shared")
    if day is not None:
        query += " AND day=?"
        args.append(day)
    if before is not None:
        if not checklist.valid_id(before):
            raise store.Problem(400, "Página de notas no válida.")
        query += " AND seq < (SELECT seq FROM trip_notes WHERE trip=? AND id=?)"
        args.extend((trip, before))
    query += " ORDER BY seq" if oldest_first else " ORDER BY seq DESC"
    if summary:
        query += " LIMIT ?"
        args.append(PAGE_SIZE + 1)
    for row in db.execute(query, args):
        yield dict(row, shared=bool(row["shared"]))


def page(db, trip, member, before, day=None):
    rows = list(visible(db, trip, member, before=before, day=day, summary=True))
    return {"items": rows[:PAGE_SIZE], "next": rows[PAGE_SIZE - 1]["id"] if len(rows) > PAGE_SIZE else None}


def read(db, trip, member, key):
    row = db.execute(f"SELECT {SUMMARY},body FROM trip_notes WHERE {VISIBLE} AND id=?",
                     (trip, member["id"], key)).fetchone()
    if not row:
        raise store.Problem(404, "Nota no disponible.")
    return dict(row, shared=bool(row["shared"]))


def body_text(data):
    body = data.get("body")
    if (not isinstance(body, str) or not body.strip() or len(body) > BODY_LIMIT
            or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\ud800-\udfff]", body)):
        raise store.Problem(400, "Escribe una nota de hasta 8.000 caracteres.")
    return body.replace("\r\n", "\n").replace("\r", "\n")


def note_fields(data):
    title = store.field(data, "title", required=True)
    if re.search(r"[\ud800-\udfff]", title):
        raise store.Problem(400, "Comprueba el título de la nota.")
    day = store.field(data, "day")
    if day:
        try:
            day = date.fromisoformat(day).isoformat()
        except ValueError:
            raise store.Problem(400, "Comprueba la fecha de la nota.")
    shared = data.get("shared")
    if type(shared) is not bool:
        raise store.Problem(400, "Indica quién puede ver la nota.")
    return title, body_text(data), day, shared


def save(db, trip, member, key, data, *, action="save"):
    planning.check_writer(member)
    if not checklist.valid_id(key):
        raise store.Problem(400, "Identificador de nota no válido.")
    expected = planning.version(data)
    row = db.execute("SELECT * FROM trip_notes WHERE trip=? AND id=?", (trip, key)).fetchone()
    if (row and row["owner"] != member["id"]) or (not row and action != "save"):
        raise store.Problem(404, "Nota no disponible.")
    current = row["version"] if row else 0
    if row and row["deleted"]:
        if action == "remove":
            return {"version": current}
        raise store.Problem(409, "La nota se ha eliminado.")
    if action != "remove":
        if action == "text":
            values = row["title"], body_text(data), row["day"], row["shared"]
        else:
            values = note_fields(data)
        if row and expected <= current and values == tuple(row[k] for k in ("title", "body", "day", "shared")):
            return {"version": current}
    if expected != current:
        raise store.Problem(409, "La nota ha cambiado. Revisa el texto actual antes de guardar.")
    if action == "remove":
        db.execute("""UPDATE trip_notes SET title='',body='',day='',shared=0,deleted=1,version=version+1
                      WHERE trip=? AND id=?""", (trip, key))
    else:
        db.execute("""INSERT INTO trip_notes(trip,id,owner,title,body,day,shared,version) VALUES(?,?,?,?,?,?,?,?)
                      ON CONFLICT(trip,id) DO UPDATE SET title=excluded.title,body=excluded.body,
                      day=excluded.day,shared=excluded.shared,version=excluded.version""",
                   (trip, key, member["id"], *values, current + 1))
    return {"version": current + 1}


def offline_html(db, trip, member, scope):
    yield (f'<section id="trip-notes" data-trip="{escape(trip)}" data-member="{escape(member["id"])}">'
           f'<h2>{i18n.t("Notas del viaje")}</h2>')
    writable = False
    for n in visible(db, trip, member, scope=scope):
        title = escape(n["title"])
        scope = i18n.t("Grupo") if n["shared"] else i18n.t("Personal")
        yield f'<article><h3>{title}</h3><p>{escape(" · ".join(filter(None, (scope, n["day"]))))}</p>'
        if n["owner"] == member["id"] and member["role"] != "viewer":
            writable = True
            label = i18n.t("Texto de {title}").format(title=title)
            yield (f'<label>{label}<textarea rows="5" style="display:block;width:95%" maxlength="{BODY_LIMIT}"'
                   f' data-id="{escape(n["id"])}" data-version="{n["version"]}">\n{escape(n["body"])}</textarea></label>'
                   f'<button type="button" disabled>{i18n.t("Guardar cambio de esta nota")}</button>')
        else:
            yield f'<p style="white-space:pre-wrap;overflow-wrap:anywhere">{escape(n["body"])}</p>'
        yield "</article>"
    if writable:
        yield ("<p>" + i18n.t("Guarda cada nota editada antes de cerrar la copia. Al volver a tener red, abre Notas del viaje "
                              "y selecciona Importar nota editada.") + "</p><script>" +
               (store.ROOT / "web" / "offline-notes.js").read_text(encoding="utf-8") + "</script>")
    yield "</section>"


def write_json(output, db, trip, member, scope):
    output.write(b"[")
    for index, note in enumerate(visible(db, trip, member, scope=scope)):
        if index:
            output.write(b",\n")
        output.write(json.dumps(note, ensure_ascii=False).encode())
    output.write(b"]\n")
