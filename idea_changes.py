"""Ideas editadas en el HTML descargado y revisión al recuperar la conexión."""

from html import escape

from checklist import valid_id
import i18n
import planning
import store


FIELDS = ("name", "day", "note", "point")


def normalized(fields):
    if not isinstance(fields, dict) or not fields.keys() <= set(FIELDS):
        raise store.Problem(400, "Campos de idea no válidos.")
    result = {}
    for k in fields:
        if k == "point":
            point = fields[k]
            if point is not None and (not isinstance(point, list) or len(point) != 2 or None in point):
                raise store.Problem(400, "Indica ambas coordenadas.")
            lat, lon = point if point is not None else (None, None)
            lat, lon = planning.coordinates({"lat": lat, "lon": lon})
            result[k] = [lat, lon] if lat is not None else None
        elif k == "day":
            result[k] = planning.idea_day(fields)
        else:
            result[k] = store.field(fields, k, required=k == "name", limit=1000 if k == "note" else 160)
    return result


def contents(row):
    return {"name": row["name"], "day": row["day"], "note": row["note"],
            "point": [row["lat"], row["lon"]] if row["lat"] is not None else None}


def reconcile(db, trip, member, data, *, apply):
    planning.check_writer(member)
    patch = data.get("patch")
    if (not isinstance(patch, dict) or patch.keys() != {"format", "trip", "member", "id", "version", "base", "edits"}
            or patch.get("format") != "trippanel-idea-v1"
            or patch.get("trip") != trip or patch.get("member") != member["id"]
            or not valid_id(patch.get("id"))):
        raise store.Problem(400, "Selecciona un cambio de idea de este viaje y perfil.")
    original_version = planning.version(patch)
    base, edits = normalized(patch.get("base")), normalized(patch.get("edits"))
    new = original_version == 0
    if (not edits or (not new and edits.keys() != base.keys())
            or (new and (base or not {"name", "day"} <= edits.keys()))):
        raise store.Problem(400, "El archivo debe contener los cambios de una idea.")
    idea = patch["id"]
    row = db.execute("SELECT * FROM ideas WHERE trip=? AND id=?", (trip, idea)).fetchone()
    if (row and (row["owner"] != member["id"] or row["deleted"])) or (not row and not new):
        raise store.Problem(404, "Idea no disponible para este perfil.")
    current = contents(row) if row else {"name": "", "day": "", "note": "", "point": None}
    current_version = row["version"] if row else 0
    if original_version > current_version:
        raise store.Problem(409, "La copia es posterior a la versión del viaje. Revisa el estado de la idea.")
    if new and row and any(current[k] != v for k, v in edits.items()):
        raise store.Problem(409, "Esta idea ya se creó y cambió. Descarga una copia actual para editarla.")

    changes = []
    for k in FIELDS:
        if k not in edits or edits[k] == current[k] or (not new and edits[k] == base[k]):
            continue
        changes.append({"field": k, "current": current[k], "edited": edits[k],
                        "conflict": not new and current[k] != base[k]})
    shared = bool(row and row["shared"])
    if not apply:
        return {"name": current["name"] or edits["name"], "new": not row, "shared": shared,
                "version": current_version, "changes": changes}
    if type(data.get("reviewVersion")) is not int or not 0 <= data["reviewVersion"] <= current_version:
        raise store.Problem(400, "Indica la versión revisada.")
    if not changes:
        return {"id": idea, "version": current_version}
    if data["reviewVersion"] != current_version:
        raise store.Problem(409, "La idea cambió durante la revisión. Compara otra vez los valores.")
    choices = data.get("choices", {})
    conflicts = {c["field"] for c in changes if c["conflict"]}
    if (not isinstance(choices, dict) or choices.keys() != conflicts
            or any(value not in ("trip", "file") for value in choices.values())):
        raise store.Problem(400, "Elige el valor que quieres conservar para cada conflicto.")
    for change in changes:
        if choices.get(change["field"]) != "trip":
            current[change["field"]] = change["edited"]
    lat, lon = current.pop("point") or (None, None)
    return planning.save_idea(db, trip, member, idea, {**current, "version": current_version,
                             "lat": lat, "lon": lon, "shared": shared})


def offline_html(db, trip, member, scope, with_points, day):
    writable = member["role"] != "viewer"
    yield (f'<section id="trip-ideas" data-trip="{escape(trip)}" data-member="{escape(member["id"])}"'
           f' data-day="{escape(day)}" data-points="{int(with_points)}"><h2>{i18n.t("Ideas del viaje")}</h2>')
    where = "trip=? AND deleted=0 AND (shared=1 OR owner=?)"
    params = [trip, member["id"]]
    if scope != "all":
        where += " AND shared=?"
        params.append(scope == "shared")
    query = f"SELECT id,owner,name,day,note,lat,lon,shared,version FROM ideas WHERE {where} ORDER BY day,rowid"
    found = False
    for row in db.execute(query, params):
        found = True
        point = (f'<p data-lat="{row["lat"]}" data-lon="{row["lon"]}">{row["lat"]}, {row["lon"]}</p>'
                 if with_points and row["lat"] is not None else "")
        scope_label = i18n.t("Grupo") if row["shared"] else i18n.t("Personal")
        yield (f'<article><h3>{escape(row["name"])}</h3><p><time>{escape(row["day"])}</time> · '
               f'{scope_label}</p><p data-note>{escape(row["note"])}</p>{point}')
        if writable and row["owner"] == member["id"]:
            yield (f'<button type="button" data-id="{escape(row["id"])}" data-version="{row["version"]}">'
                   f'{i18n.t("Editar idea")}</button>')
        yield "</article>"
    if not found:
        yield "<p>" + i18n.t("No hay ideas en esta selección.") + "</p>"
    if writable:
        yield ('<button type="button" data-new>' + i18n.t("Nueva idea personal") + "</button>"
               "<p>" + i18n.t("Guarda cada cambio en un archivo antes de cerrar la copia. Al recuperar la conexión, "
                              "abre Viaje → Ideas → Importar idea editada.") + "</p><script>" +
               (store.ROOT / "web" / "offline-ideas.js").read_text(encoding="utf-8") + "</script>")
    yield "</section>"
