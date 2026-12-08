"""Preparativos personales y compartidos y sus cambios de estado sin conexión."""

from datetime import date
from html import escape
import json
import re

import i18n
import planning
import store


KINDS = {"task": i18n.mark("Tareas"), "packing": i18n.mark("Equipaje")}
FORMAT = "trippanel-checklist-v1"


def visible_rows(db, trip, member, ids=None):
    query = """SELECT id,owner,kind,name,day,shared,assignee,done,version FROM checklist
               WHERE trip=? AND deleted=0 AND (owner=? OR shared=1)"""
    params = [trip, member["id"]]
    if ids is not None:
        query += " AND id IN (SELECT value FROM json_each(?))"
        params.append(json.dumps(ids))
    return db.execute(query + " ORDER BY done,day='',day,rowid", params)


def visible(db, trip, member):
    return [dict(row, shared=bool(row["shared"]), done=bool(row["done"]))
            for row in visible_rows(db, trip, member)]


def valid_id(key):
    return isinstance(key, str) and re.fullmatch(r"[A-Za-z0-9_-]{16,64}", key) is not None


def edit_version(member, key, data):
    planning.check_writer(member)
    if not valid_id(key):
        raise store.Problem(400, "Identificador de preparativo no válido.")
    return planning.version(data)


def set_done(db, trip, member, key, data, *, preview=False):
    expected = edit_version(member, key, data)
    done = data.get("done")
    if type(done) is not bool:
        raise store.Problem(400, "Indica si el preparativo está listo.")
    row = db.execute("""SELECT done,version FROM checklist
                        WHERE trip=? AND id=? AND deleted=0 AND (owner=? OR shared=1)""",
                     (trip, key, member["id"])).fetchone()
    if not row:
        raise store.Problem(404, "Preparativo no disponible.")
    current = row["version"]
    if expected <= current and bool(row["done"]) == done:
        return {"version": current, "status": "unchanged"}
    if expected != current:
        raise store.Problem(409, "El preparativo ha cambiado. Revisa la versión actual.")
    if preview:
        return {"version": current, "status": "pending"}
    db.execute("UPDATE checklist SET done=?,version=version+1 WHERE trip=? AND id=?", (done, trip, key))
    return {"version": current + 1, "status": "applied"}


def save(db, trip, member, key, data, *, remove=False):
    expected = edit_version(member, key, data)
    row = db.execute("SELECT * FROM checklist WHERE trip=? AND id=?", (trip, key)).fetchone()
    if (row and row["owner"] != member["id"]) or (not row and remove):
        raise store.Problem(404, "Preparativo no disponible.")
    if row and row["deleted"]:
        if remove:
            return {"version": row["version"]}
        raise store.Problem(409, "Este preparativo se ha eliminado.")
    current = row["version"] if row else 0
    if not remove:
        name = store.field(data, "name", required=True)
        kind = store.field(data, "kind", required=True)
        shared = data.get("shared")
        if kind not in KINDS or type(shared) is not bool:
            raise store.Problem(400, "Comprueba la lista y su visibilidad.")
        day = store.field(data, "day")
        if day:
            try:
                day = date.fromisoformat(day).isoformat()
            except ValueError:
                raise store.Problem(400, "Comprueba la fecha del preparativo.")
        assignee = None if data.get("assignee") is None else store.field(data, "assignee") or None
        if not shared:
            if assignee and assignee != member["id"]:
                raise store.Problem(400, "Para asignarlo a otra persona debes compartirlo.")
            assignee = member["id"]
        if assignee and not db.execute("SELECT 1 FROM members WHERE trip=? AND id=?", (trip, assignee)).fetchone():
            raise store.Problem(400, "Selecciona una persona de este viaje.")
        values = (name, kind, day, int(shared), assignee)
        if row and expected <= current and values == tuple(row[k] for k in ("name", "kind", "day", "shared", "assignee")):
            return {"version": current}
    if expected != current:
        raise store.Problem(409, "El preparativo ha cambiado. Revisa la versión actual.")
    if remove:
        db.execute("""UPDATE checklist SET name='',day='',assignee=NULL,shared=0,deleted=1,version=version+1
                      WHERE trip=? AND id=?""", (trip, key))
    else:
        db.execute("""INSERT INTO checklist(trip,id,owner,name,kind,day,shared,assignee,version)
                      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(trip,id) DO UPDATE SET
                      name=excluded.name,kind=excluded.kind,day=excluded.day,shared=excluded.shared,
                      assignee=excluded.assignee,version=excluded.version""",
                   (trip, key, member["id"], *values, current + 1))
    return {"version": current + 1}


def reconcile(db, trip, member, data, *, preview=False):
    planning.check_writer(member)
    if (data.get("format") != FORMAT or data.get("trip") != trip or data.get("member") != member["id"]):
        raise store.Problem(400, "El archivo debe pertenecer a este viaje y a tu perfil.")
    items = data.get("items")
    if not isinstance(items, list) or not items:
        raise store.Problem(400, "El archivo no contiene cambios de preparativos.")
    seen = set()
    results = []
    for item in items:
        if not isinstance(item, dict) or not valid_id(item.get("id")) or item["id"] in seen or type(item.get("done")) is not bool:
            raise store.Problem(400, "El archivo contiene un cambio de preparativo no válido.")
        key = item["id"]
        seen.add(key)
        try:
            status = set_done(db, trip, member, key, item, preview=preview)["status"]
        except store.Problem as error:
            if error.status not in (404, 409):
                raise
            status = "unavailable" if error.status == 404 else "conflict"
        results.append({"id": key, "status": status})
    return {"items": results}


def offline_html(view, items, writable):
    if not items:
        return ""
    people = {p["id"]: p["name"] for p in view["members"]}
    sections = []
    for kind, heading in KINDS.items():
        rows = []
        for item in items:
            if item["kind"] != kind:
                continue
            attrs = (f'data-id="{escape(item["id"])}" data-version="{item["version"]}"' if writable else "disabled")
            mark = " checked" if item["done"] else ""
            owner = people[item["assignee"]] if item["assignee"] else i18n.t("Sin asignar")
            scope = i18n.t("Grupo") if item["shared"] else i18n.t("Personal")
            caption = " · ".join(filter(None, (scope, owner, item["day"])))
            rows.append(f'<li><label><input type="checkbox" {attrs}{mark}> {escape(item["name"])}</label>'
                        f' <small>{escape(caption)}</small></li>')
        if rows:
            sections.append(f"<h3>{i18n.shown(heading)}</h3><ul>{''.join(rows)}</ul>")
    controls = ""
    if writable:
        script = (store.ROOT / "web" / "offline-checklist.js").read_text(encoding="utf-8")
        controls = ("<p>" + i18n.t("Marca lo que hayas preparado. Antes de cerrar esta copia, guarda los cambios "
                                   "e impórtalos en Viaje → Preparativos cuando vuelvas a tener conexión.") + "</p>"
                    '<button id="save-checklist" disabled>' + i18n.t("Guardar cambios de preparativos") + "</button>"
                    f"<script>{script}</script>")
    return (f'<section id="offline-checklist" data-trip="{escape(view["id"])}" data-member="{escape(view["me"])}">'
            f'<h2>{i18n.t("Preparativos")}</h2>{"".join(sections)}{controls}</section>')
