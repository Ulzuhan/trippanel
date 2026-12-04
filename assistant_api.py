"""Herramientas MCP de TripPanel. Un token representa a una persona en un único viaje."""

import hashlib
import json
import re

import inbound
import store

PROTOCOL = "2025-11-25"
VERSIONS = {PROTOCOL, "2025-06-18", "2025-03-26"}
GRANTS = {
    "viewer": {"read"},
    "contributor": {"read", "contribute"},
    "reviewer": {"read", "contribute", "review"},
}


def credentials(db, trip, member):
    return [
        dict(r, scopes=json.loads(r["scopes"]))
        for r in db.execute(
            """SELECT id,label,scopes,expires FROM assistant_keys
           WHERE trip=? AND member=? AND expires>unixepoch() ORDER BY rowid DESC""",
            (trip, member["id"]),
        )
    ]


def issue(db, trip, member, data):
    label = store.field(data, "label", required=True, limit=80)
    scopes = data.get("scopes")
    if (
        not isinstance(scopes, list)
        or not scopes
        or not all(isinstance(s, str) and s in GRANTS[member["role"]] for s in scopes)
    ):
        raise store.Problem(403, "Los permisos solicitados exceden los de tu cuenta.")
    token = "tp_" + store.key()
    id = store.key()
    db.execute(
        """INSERT INTO assistant_keys(id,trip,member,label,secret,scopes,expires)
                  VALUES(?,?,?,?,?,?,unixepoch()+2592000)""",
        (
            id,
            trip,
            member["id"],
            label,
            store.digest(token),
            json.dumps(sorted(set(scopes))),
        ),
    )
    return {"id": id, "token": token}


def authenticate(db, authorization):
    prefix, _, secret = authorization.partition(" ")
    if prefix.lower() != "bearer" or not secret.startswith("tp_") or len(secret) > 100:
        raise store.Problem(401, "Se requiere una credencial de asistente vigente.")
    credential = db.execute(
        "SELECT * FROM assistant_keys WHERE secret=? AND expires>unixepoch()",
        (store.digest(secret),),
    ).fetchone()
    if not credential:
        raise store.Problem(401, "La credencial ha caducado o se ha revocado.")
    member = db.execute(
        "SELECT * FROM members WHERE trip=? AND id=?",
        (credential["trip"], credential["member"]),
    ).fetchone()
    return member, set(json.loads(credential["scopes"])) & GRANTS[member["role"]]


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
