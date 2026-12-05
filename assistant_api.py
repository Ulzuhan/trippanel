"""Herramientas MCP de TripPanel. Un token representa a una persona en un único viaje."""

import hashlib
import json
import re
import time
from urllib.parse import urlencode

import identity
import inbound
import store

PROTOCOL = "2025-11-25"
VERSIONS = {PROTOCOL, "2025-06-18", "2025-03-26"}
GRANTS = {
    "viewer": {"read"},
    "contributor": {"read", "contribute"},
    "reviewer": {"read", "contribute", "review"},
}


LIFETIME = 30 * 86400
PICKUP = 600
RENEWAL = 900
REVOKED = "La credencial ha caducado o se ha revocado."
SUSPENDED = "Credencial suspendida. Vuelve a crearla desde TripPanel con Account."


def requested(member, data):
    label = store.field(data, "label", required=True, limit=80)
    scopes = data.get("scopes")
    if (
        not isinstance(scopes, list)
        or not scopes
        or not all(isinstance(s, str) and s in GRANTS[member["role"]] for s in scopes)
    ):
        raise store.Problem(403, "Los permisos solicitados exceden los de tu cuenta.")
    return label, sorted(set(scopes))


def credentials(db, trip, member, binding="local"):
    return [
        {
            "id": r["id"],
            "label": r["label"],
            "scopes": json.loads(r["scopes"]),
            "expires": r["expires"],
            "used": r["used"],
            "status": "suspended" if r["suspended"] or r["binding"] != binding else "active",
        }
        for r in db.execute(
            """SELECT * FROM assistant_credentials WHERE trip=? AND principal=? AND secret IS NOT NULL
               AND expires>unixepoch() ORDER BY created DESC, rowid DESC""",
            (trip, member["session"]),
        )
    ]


def issue(db, trip, member, data):
    """Modo local: la credencial se crea y se entrega en el acto."""
    label, scopes = requested(member, data)
    token = "tp_" + store.key()
    id = store.key()
    db.execute(
        """INSERT INTO assistant_credentials(id,principal,trip,label,secret,scopes,expires,binding)
           VALUES(?,?,?,?,?,?,unixepoch()+?,'local')""",
        (id, member["session"], trip, label, store.digest(token), json.dumps(scopes), LIFETIME),
    )
    return {"id": id, "token": token}


def authorized(db, cfg, grant):
    """Modo Account: Account ha acreditado a la misma cuenta. Devuelve adónde ir a recogerla."""
    request = grant["assistant"]
    member = db.execute(
        "SELECT * FROM members WHERE trip=? AND session=?",
        (request["trip"], request["principal"]),
    ).fetchone()
    if not member:
        raise store.Problem(404, "Viaje no disponible.")
    if not set(json.loads(request["scopes"])) <= GRANTS[member["role"]]:
        raise store.Problem(403, "Los permisos solicitados exceden los de tu cuenta.")
    db.execute(
        "DELETE FROM assistant_credentials WHERE secret IS NULL AND created<=unixepoch()-?",
        (PICKUP,),
    )
    id = store.key()
    db.execute(
        """INSERT INTO assistant_credentials(id,principal,trip,label,scopes,expires,binding,subject,sid,sealed,renewed)
           VALUES(?,?,?,?,?,unixepoch()+?,?,?,?,?,unixepoch())""",
        (
            id,
            request["principal"],
            request["trip"],
            request["label"],
            request["scopes"],
            LIFETIME,
            cfg.binding,
            grant["subject"],
            grant["sid"],
            identity.seal_grant(cfg, id, grant["refresh"]),
        ),
    )
    return "/?" + urlencode({"viaje": request["trip"], "asistente": id})


def collect(db, trip, member, id):
    """Entrega el token de una credencial acreditada por Account una sola vez."""
    db.execute(
        "DELETE FROM assistant_credentials WHERE secret IS NULL AND created<=unixepoch()-?",
        (PICKUP,),
    )
    token = "tp_" + store.key()
    if not db.execute(
        """UPDATE assistant_credentials SET secret=? WHERE id=? AND trip=? AND principal=?
           AND secret IS NULL AND suspended IS NULL""",
        (store.digest(token), id, trip, member["session"]),
    ).rowcount:
        db.commit()  # The purge stands even though nothing is delivered.
        raise store.Problem(404, "La credencial ya se ha entregado o ha caducado. Crea otra.")
    return {"id": id, "token": token}


def revoke(db, trip, member, id):
    """Borra la credencial y devuelve la fila para cerrar después su sesión en Account."""
    where = (id, trip, member["session"])
    row = db.execute(
        "SELECT * FROM assistant_credentials WHERE id=? AND trip=? AND principal=?", where
    ).fetchone()
    db.execute("DELETE FROM assistant_credentials WHERE id=? AND trip=? AND principal=?", where)
    return row


def close(provider, row):
    """Intento sin garantía, fuera de la transacción, de cerrar la sesión de una credencial revocada."""
    if not provider or not row or not row["sealed"] or row["binding"] != provider.cfg.binding:
        return False
    refresh = identity.unseal_grant(provider.cfg, row["id"], row["sealed"])
    return bool(refresh) and provider.close_grant(row["subject"], refresh)


def renew(db, provider, row):
    """Renueva la concesión con la base liberada. Devuelve la fila vigente o lanza 401 o 503."""
    cfg = provider.cfg
    refresh = identity.unseal_grant(cfg, row["id"], row["sealed"]) if row["sealed"] else None
    if not refresh:
        db.execute(
            "UPDATE assistant_credentials SET suspended='sello',sealed=NULL WHERE id=?",
            (row["id"],),
        )
        db.commit()
        raise store.Problem(401, SUSPENDED)
    db.commit()
    verdict, renewed, access = provider.renew(row["subject"], refresh)
    db.execute("BEGIN IMMEDIATE")
    current = db.execute(
        "SELECT * FROM assistant_credentials WHERE id=?", (row["id"],)
    ).fetchone()
    if not current:
        db.commit()
        if access:
            provider.logout(access)
        raise store.Problem(401, REVOKED)
    if current["sealed"] != row["sealed"]:
        # Another call renewed or suspended it meanwhile; its outcome stands.
        if current["suspended"]:
            raise store.Problem(401, SUSPENDED)
        if current["renewed"] and current["renewed"] > int(time.time()) - RENEWAL:
            return current
        raise store.Problem(503, "Account no responde. Vuelve a intentarlo en unos minutos.")
    if verdict == "ok":
        db.execute(
            "UPDATE assistant_credentials SET sealed=?,renewed=unixepoch() WHERE id=?",
            (identity.seal_grant(cfg, row["id"], renewed), row["id"]),
        )
        db.commit()
        db.execute("BEGIN IMMEDIATE")
        return db.execute(
            "SELECT * FROM assistant_credentials WHERE id=?", (row["id"],)
        ).fetchone()
    if verdict == "denied":
        db.execute(
            "UPDATE assistant_credentials SET suspended='account',sealed=NULL WHERE id=?",
            (row["id"],),
        )
        db.commit()
        if access:
            provider.logout(access)
        raise store.Problem(401, SUSPENDED)
    if renewed:
        db.execute(
            "UPDATE assistant_credentials SET sealed=? WHERE id=?",
            (identity.seal_grant(cfg, row["id"], renewed), row["id"]),
        )
    db.commit()
    raise store.Problem(503, "Account no responde. Vuelve a intentarlo en unos minutos.")


def authenticate(db, authorization, provider=None, *, write=False):
    prefix, _, secret = authorization.partition(" ")
    if prefix.lower() != "bearer" or not secret.startswith("tp_") or len(secret) > 100:
        raise store.Problem(401, "Se requiere una credencial de asistente vigente.")
    row = db.execute(
        "SELECT * FROM assistant_credentials WHERE secret=? AND expires>unixepoch()",
        (store.digest(secret),),
    ).fetchone()
    if not row:
        raise store.Problem(401, REVOKED)
    if row["suspended"] or row["binding"] != (provider.cfg.binding if provider else "local"):
        raise store.Problem(401, SUSPENDED)
    if provider and write and (row["renewed"] or 0) <= int(time.time()) - RENEWAL:
        row = renew(db, provider, row)
    member = db.execute(
        "SELECT * FROM members WHERE trip=? AND session=?", (row["trip"], row["principal"])
    ).fetchone()
    if not member:
        raise store.Problem(401, REVOKED)
    if write:
        db.execute(
            "UPDATE assistant_credentials SET used=unixepoch() WHERE id=?", (row["id"],)
        )
    return member, set(json.loads(row["scopes"])) & GRANTS[member["role"]]


def string(description):
    return {"type": "string", "description": description}


def tool(description, properties, required):
    return {
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": properties,
            "required": required,
            "additionalProperties": False,
        },
    }


REQUEST = string(
    "Identificador estable de la operación. Reutilízalo al reintentar la misma petición."
)
BOOKING = string("Identificador de la reserva en el itinerario.")
BOOKING_FIELDS = {
    "kind": {"type": "string", "enum": sorted(store.KINDS)},
    "date": string("Fecha en la zona del viaje YYYY-MM-DD"),
    "travelers": {"type": "array", "items": {"type": "string"}, "minItems": 1},
    "from": string("Origen del transporte u oficina de recogida del coche"),
    "to": string("Destino del transporte u oficina de devolución del coche"),
    "depart": string("Hora de salida o inicio de la reserva HH:MM"),
    "arrive": string("Hora de llegada o fin de la reserva HH:MM"),
    "arriveDate": string("Fecha de llegada o fin si cambia el día"),
    "flightNumber": string("Número de vuelo"),
    "departureTimezone": string("Zona IANA del aeropuerto de salida. Los horarios se introducen en la zona del viaje."),
    "ship": string("Nombre del barco del crucero"),
    "cabin": string("Camarote privado de esta etapa"),
    "trainNumber": string("Número o servicio de tren"),
    "platform": string("Andén de salida"),
    **{name: string(label) for points in store.BOARDING_POINTS.values() for name, label, _ in points},
    "baggageAllowance": string("Equipaje incluido en el billete de vuelo o ferry, privado de la reserva"),
    "seat": string("Coche y asiento privados"),
    "pickupInstructions": string("Instrucciones privadas de recogida del coche"),
    "returnInstructions": string("Instrucciones privadas de devolución del coche"),
    "bagDropCloses": string("Cierre de equipaje HH:MM"),
    "location": string("Nombre compartido del restaurante, actividad o lugar de estancia"),
    "address": string("Dirección o punto de encuentro privado de un restaurante o actividad"),
    "partySize": {"type": "integer", "minimum": 1, "description": "Número privado de plazas reservadas"},
    "checkIn": string("Hora de entrada HH:MM"),
    "checkOutDate": string("Fecha de salida del alojamiento YYYY-MM-DD"),
    "provider": string("Operador"),
    "locator": string("Localizador privado autorizado por la persona"),
    "note": string("Nota privada"),
    "pdf": string(
        "PDF autorizado expresamente por el viajero, codificado en base64, máximo 4 MiB."
    ),
}
LEG_FIELDS = {k: v for k, v in BOOKING_FIELDS.items() if k != "pdf"}
MORE_LEGS = {"type": "array", "maxItems": 199, "description": "Tramos adicionales en orden, cada uno con sus viajeros. "
             "Todos los viajeros seleccionados podrán abrir el mismo billete y ver el localizador.",
             "items": {"type": "object", "properties": LEG_FIELDS, "required": ["kind", "date", "travelers"],
                       "additionalProperties": False}}
TOOLS = {
    "get_itinerary": (
        "read",
        tool("Consulta horarios y viajeros del viaje autorizado.", {}, []),
    ),
    "get_changes": (
        "read",
        tool(
            "Consulta cambios de las reservas a las que tienes acceso, incluidos valores anteriores y propuestos.",
            {},
            [],
        ),
    ),
    "add_booking": (
        "contribute",
        tool(
            "Registra una reserva aportada por el viajero. Selecciona los viajeros que podrán ver el billete.",
            {"requestId": REQUEST, **BOOKING_FIELDS, "commonLocator": string("Localizador común si difiere del primero"),
             "additionalLegs": MORE_LEGS},
            ["requestId", "kind", "date", "travelers"],
        ),
    ),
    "import_email": (
        "contribute",
        tool(
            "Importa un correo que el viajero ha elegido en su bandeja personal del viaje. "
            "Usa el EML original para cotejar la reserva y sus adjuntos. Devuelve el identificador del recibo.",
            {"requestId": REQUEST, "eml": string("Mensaje EML completo en base64, máximo 4 MiB antes de codificar.")},
            ["requestId", "eml"],
        ),
    ),
    "propose_time": (
        "contribute",
        tool(
            "Propone un nuevo horario para revisión.",
            {
                "requestId": REQUEST,
                "booking": BOOKING,
                "time": string("Hora HH:MM"),
                "date": string("Nueva fecha de inicio YYYY-MM-DD"),
                "arrive": string("Nueva hora de llegada, fin o devolución HH:MM"),
                "arriveDate": string("Fecha de llegada, fin o devolución YYYY-MM-DD"),
                "checkOutDate": string("Fecha de salida propuesta para un alojamiento YYYY-MM-DD"),
                "reason": string("Motivo o fuente"),
                "bagDropCloses": string("Cierre de equipaje HH:MM"),
            },
            ["requestId", "booking", "time", "reason"],
        ),
    ),
    "approve_change": (
        "review",
        tool(
            "Aplica la propuesta revisada y avisa a los viajeros. Si devuelve review, consulta el nuevo aviso antes de aprobarlo.",
            {"change": string("Identificador de la propuesta revisada")},
            ["change"],
        ),
    ),
}


def arguments_for(name, args):
    schema = TOOLS[name][1]["inputSchema"]
    check_arguments(schema, args)
    if "requestId" in args and not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,120}", args["requestId"]):
        raise store.Problem(400, "Indica un requestId estable de hasta 120 caracteres.")


def check_arguments(schema, args):
    if (
        not isinstance(args, dict)
        or set(schema["required"]) - args.keys()
        or args.keys() - schema["properties"].keys()
    ):
        raise store.Problem(
            400, "Comprueba los argumentos requeridos de la herramienta."
        )
    for k, v in args.items():
        if k == "additionalLegs":
            if not isinstance(v, list) or len(v) > MORE_LEGS["maxItems"]:
                raise store.Problem(400, "Indica hasta 200 tramos por reserva.")
            for leg in v:
                check_arguments(MORE_LEGS["items"], leg)
        elif k == "travelers":
            if (
                not isinstance(v, list)
                or not v
                or not all(isinstance(p, str) for p in v)
            ):
                raise store.Problem(400, "Indica los identificadores de los viajeros.")
        elif schema["properties"][k]["type"] == "integer":
            if type(v) is not int or v < 1:
                raise store.Problem(400, "Indica un número de plazas positivo.")
        elif not isinstance(v, str) or (
            "enum" in schema["properties"][k]
            and v not in schema["properties"][k]["enum"]
        ):
            raise store.Problem(400, "Argumento no válido.")


def call(db, member, scopes, name, args):
    if name not in TOOLS or TOOLS[name][0] not in scopes:
        raise store.Problem(
            403, "La credencial carece de permiso para esta herramienta."
        )
    arguments_for(name, args)
    trip = member["trip"]
    if name == "get_itinerary":
        # Use the restricted projection even if the member owns the trip.
        view = store.trip_view(db, trip, include_travelers=True)
        view["me"] = member["id"]
        view["members"] = [
            dict(r)
            for r in db.execute(
                "SELECT id,name FROM members WHERE trip=? ORDER BY rowid", (trip,)
            )
        ]
        return view
    if name == "get_changes":
        view = store.trip_view(db, trip, member)
        return {
            "changes": [
                {
                    k: c[k]
                    for k in (
                        "id",
                        "booking",
                        "kind",
                        "status",
                        "base",
                        "previous",
                        "patch",
                    )
                }
                for c in view["changes"]
            ]
        }
    if name == "approve_change":
        return store.approve(db, trip, member, args["change"]) or {"id": args["change"], "status": "applied"}
    request_id = args["requestId"]
    fingerprint = hashlib.sha256(
        json.dumps(args, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    identity = (trip, member["id"], name, request_id)
    old = db.execute(
        "SELECT sha,result FROM assistant_requests WHERE trip=? AND member=? AND tool=? AND request=?",
        identity,
    ).fetchone()
    if old:
        if old["sha"] != fingerprint:
            raise store.Problem(409, "El requestId ya corresponde a otros datos.")
        return json.loads(old["result"])
    if name == "add_booking":
        id = store.new_booking(db, trip, member, args, source="assistant")
        result = {"id": id, "status": "created", "source": "assistant"}
        if args.get("additionalLegs"):
            result["legIds"] = store.leg_ids(db, trip, id)
    elif name == "import_email":
        receipt = inbound.upload(db, trip, member, args["eml"])
        result = {"id": receipt["id"], "status": "received"}
    else:
        id = store.propose(db, trip, member, args)
        result = {"id": id, "status": "pending"}
    db.execute(
        "INSERT INTO assistant_requests VALUES(?,?,?,?,?,?)",
        (*identity, fingerprint, json.dumps(result)),
    )
    return result


def rpc(db, member, scopes, body):
    """Un intercambio Streamable HTTP sin estado de sesión ni flujo SSE persistente."""
    id = body.get("id")

    def error(code, message):
        return 200, {
            "jsonrpc": "2.0",
            "id": id,
            "error": {"code": code, "message": message},
        }

    method = body.get("method")
    if (
        body.get("jsonrpc") != "2.0"
        or not isinstance(method, str)
        or ("id" in body and (isinstance(id, bool) or not isinstance(id, (str, int))))
    ):
        return error(-32600, "Solicitud JSON-RPC no válida.")
    if "id" not in body:
        return 202, None
    params = body.get("params", {})
    if not isinstance(params, dict):
        return error(-32602, "Los parámetros deben ser un objeto.")
    if method == "initialize":
        version = params.get("protocolVersion")
        result = {
            "protocolVersion": version
            if isinstance(version, str) and version in VERSIONS
            else PROTOCOL,
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "TripPanel", "version": "0.1.0"},
        }
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {
            "tools": [
                {"name": name, **spec}
                for name, (scope, spec) in TOOLS.items()
                if scope in scopes
            ]
        }
    elif method == "tools/call":
        name = params.get("name")
        if not isinstance(name, str) or name not in TOOLS:
            return error(-32602, "Herramienta desconocida.")
        db.execute("SAVEPOINT mcp_call")
        try:
            item = call(db, member, scopes, name, params.get("arguments", {}))
            result = {
                "content": [
                    {"type": "text", "text": json.dumps(item, ensure_ascii=False)}
                ],
                "structuredContent": item,
            }
        except store.Problem as exc:
            db.execute("ROLLBACK TO mcp_call")
            result = {"isError": True, "content": [{"type": "text", "text": str(exc)}]}
        db.execute("RELEASE mcp_call")
    else:
        return error(-32601, "Método desconocido.")
    return 200, {"jsonrpc": "2.0", "id": id, "result": result}
