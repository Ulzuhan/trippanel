"""Herramientas MCP de TripPanel. Un token representa a una persona en todos sus viajes o en uno."""

import hashlib
import hmac
import json
import re
import time
from urllib.parse import urlencode

import booking_documents
import identity
import inbound
import reservation_review
import store

PROTOCOL = "2025-11-25"
VERSIONS = {PROTOCOL, "2025-06-18", "2025-03-26"}
GRANTS = {
    "viewer": {"read"},
    "contributor": {"read", "contribute"},
    "reviewer": {"read", "contribute", "review"},
}


# Account scopes exist only for credentials that reach all of the person's trips.
ACCOUNT_SCOPES = {"manage", "delete"}
SCOPES = GRANTS["reviewer"] | ACCOUNT_SCOPES
LIFETIME = 30 * 86400
PICKUP = 600
CONFIRMATION = 600
RENEWAL = 900
REVOKED = "La credencial ha caducado o se ha revocado."
SUSPENDED = "Credencial suspendida. Vuelve a crearla desde TripPanel con Account."


def requested(data, allowed):
    """Valida nombre y permisos de una credencial nueva frente a los que se pueden conceder."""
    label = store.field(data, "label", required=True, limit=80)
    scopes = data.get("scopes")
    if (
        not isinstance(scopes, list)
        or not scopes
        or not all(isinstance(s, str) and s in allowed for s in scopes)
    ):
        raise store.Problem(403, "Los permisos solicitados exceden los de tu cuenta.")
    return label, sorted(set(scopes))


def describe(row, binding, clients, resource, *, in_trip=False):
    """Mostrar el acceso efectivo sin fiarnos del nombre elegido para una clave manual."""
    scopes = json.loads(row["scopes"])
    allowed = GRANTS.get(row["role"], set())
    if in_trip and row["owner"] and not row["trip"]:
        allowed = allowed | ACCOUNT_SCOPES
    effective = [s for s in scopes if s in allowed] if row["trip"] or in_trip else scopes
    oauth = row["client"] is not None
    recovery = None
    if row["trip"] and not row["role"]:
        recovery = "membership"
    elif oauth and (clients.get(row["client"]) != row["redirect"] or resource != row["resource"]):
        recovery = "registration"
    status = "active"
    if row["expired"]:
        status = "expired"
    elif row["suspended"] or row["binding"] != binding or recovery:
        status = "suspended"
    elif effective != scopes:
        status = "limited"
    return {
        "id": row["id"], "label": row["label"], "scopes": scopes,
        "effectiveScopes": effective if status in ("active", "limited") else [],
        "expires": row["expires"], "used": row["used"], "status": status,
        "kind": "oauth" if oauth else "manual",
        **({"recovery": recovery} if recovery else {}),
    }


def connections(db, principal, binding, *, trip=None, clients=None, resource=None):
    """Omitir códigos sin canjear, claves sin recoger y títulos de viajes sin acceso."""
    rows = db.execute(
        """SELECT c.id,c.label,c.scopes,c.trip,c.used,c.expires,c.binding,c.suspended,
                  c.expires<=unixepoch() AS expired, m.role,t.title,m.id=t.owner AS owner,
                  g.client,g.redirect,g.resource
           FROM assistant_credentials c
           LEFT JOIN mcp_grants g ON g.credential=c.id
           LEFT JOIN members m ON m.trip=coalesce(c.trip,?) AND m.session=c.principal
           LEFT JOIN trips t ON t.id=m.trip
           WHERE c.principal=? AND c.secret IS NOT NULL AND g.code IS NULL
             AND (? IS NULL OR c.trip=? OR c.trip IS NULL) AND c.expires>unixepoch()-86400
           ORDER BY expired, c.trip IS NOT NULL, c.created DESC, c.rowid DESC""",
        (trip, principal, trip, trip),
    )
    result = []
    for row in rows:
        item = describe(row, binding, clients or {}, resource, in_trip=trip is not None)
        if trip is None:
            item.update(trip=row["trip"], tripTitle=row["title"])
        elif row["trip"] is None:
            item["accountWide"] = True
        result.append(item)
    return result


def issue(db, principal, trip, label, scopes):
    """Modo local: la credencial se crea y se entrega en el acto."""
    token = "tp_" + store.key()
    id = store.key()
    db.execute(
        """INSERT INTO assistant_credentials(id,principal,trip,label,secret,scopes,expires,binding)
           VALUES(?,?,?,?,?,?,unixepoch()+?,'local')""",
        (id, principal, trip, label, store.digest(token), json.dumps(scopes), LIFETIME),
    )
    return {"id": id, "token": token}


def authorized(db, cfg, grant, *, return_id=False):
    """Modo Account: Account ha acreditado a la misma cuenta. Devuelve adónde ir a recogerla."""
    request = grant["assistant"]
    allowed = SCOPES
    if request["trip"]:
        member = db.execute(
            "SELECT * FROM members WHERE trip=? AND session=?",
            (request["trip"], request["principal"]),
        ).fetchone()
        if not member:
            raise store.Problem(404, "Viaje no disponible.")
        allowed = GRANTS[member["role"]]
    if not set(json.loads(request["scopes"])) <= allowed:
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
    if return_id:
        return id
    if request["trip"]:
        return "/?" + urlencode({"viaje": request["trip"], "asistente": id})
    return "/?" + urlencode({"asistente": id})


def owned(trip):
    """Filtro de una credencial de la persona: de ese viaje, o de cualquier alcance."""
    return (" AND trip=?", (trip,)) if trip else ("", ())


def collect(db, principal, id, trip=None):
    """Entrega el token de una credencial acreditada por Account una sola vez."""
    db.execute(
        "DELETE FROM assistant_credentials WHERE secret IS NULL AND created<=unixepoch()-?",
        (PICKUP,),
    )
    token = "tp_" + store.key()
    clause, values = owned(trip)
    if not db.execute(
        "UPDATE assistant_credentials SET secret=? WHERE id=? AND principal=? AND secret IS NULL AND suspended IS NULL"
        + clause,
        (store.digest(token), id, principal, *values),
    ).rowcount:
        db.commit()  # The purge stands even though nothing is delivered.
        raise store.Problem(404, "La credencial ya se ha entregado o ha caducado. Crea otra.")
    return {"id": id, "token": token}


def revoke(db, principal, id, trip=None):
    """Borra la credencial y devuelve la fila para cerrar después su sesión en Account."""
    clause, values = owned(trip)
    where = (id, principal, *values)
    row = db.execute(
        "SELECT * FROM assistant_credentials WHERE id=? AND principal=?" + clause, where
    ).fetchone()
    db.execute("DELETE FROM assistant_credentials WHERE id=? AND principal=?" + clause, where)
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


class Grant:
    """Lo que una credencial permite en una llamada. Con alcance de cuenta, trip es None."""

    def __init__(self, row, member):
        self.row, self.member = row, member
        self.id, self.principal, self.trip = row["id"], row["principal"], row["trip"]
        self.scopes = set(json.loads(row["scopes"]))
        self.closing = []  # Credentials whose Account session closes after the commit.

    @property
    def visible(self):
        if self.trip:
            return self.scopes & GRANTS[self.member["role"]]
        return self.scopes

    def member_for(self, db, trip):
        if self.trip:
            if trip not in (None, self.trip):
                raise store.Problem(404, "Viaje no disponible.")
            return self.member
        if trip is None:
            raise store.Problem(400, "Indica el viaje. Consulta list_trips.")
        member = db.execute(
            "SELECT * FROM members WHERE trip=? AND session=?", (trip, self.principal)
        ).fetchone()
        if not member:
            raise store.Problem(404, "Viaje no disponible.")
        return member


def authenticate(db, authorization, provider=None, *, write=False):
    prefix, _, secret = authorization.partition(" ")
    if prefix.lower() != "bearer" or not secret.startswith(("tp_", "tpo_")) or len(secret) > 100:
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
    member = None
    if row["trip"]:
        member = db.execute(
            "SELECT * FROM members WHERE trip=? AND session=?", (row["trip"], row["principal"])
        ).fetchone()
        if not member:
            raise store.Problem(401, REVOKED)
    if write:
        db.execute(
            "UPDATE assistant_credentials SET used=unixepoch() WHERE id=?", (row["id"],)
        )
    return Grant(row, member)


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
    "bagDropDate": string("Fecha del cierre de equipaje YYYY-MM-DD si es el día anterior, en la zona del viaje"),
    "location": string("Nombre compartido del restaurante, actividad o lugar de estancia"),
    "address": string("Dirección o punto de encuentro privado de un restaurante o actividad"),
    "partySize": {"type": "integer", "minimum": 1, "description": "Número privado de plazas reservadas"},
    "checkIn": string("Hora de entrada HH:MM. Omitir si está pendiente de confirmar."),
    "checkOutDate": string("Fecha de salida del alojamiento YYYY-MM-DD"),
    "provider": string("Operador"),
    "locator": string("Localizador privado autorizado por la persona"),
    "note": string("Nota privada"),
    "url": string(
        "Enlace privado a la reserva en la web del proveedor, http o https, hasta 2048 caracteres. "
        "Solo lo verán quien aporta la reserva y sus viajeros. Equivale a links con kind booking."
    ),
    "links": {
        "type": "array",
        "maxItems": len(store.LINK_KINDS),
        "description": "Enlaces privados de la reserva, como mucho uno de cada tipo: booking (abrir la reserva), "
        "checkin, directions (cómo llegar) y source (el correo o la cuenta de donde sale). Los ven quien aporta la "
        "reserva y sus viajeros, salvo source, que solo ve quien la aporta. Un enlace a un buzón o a una cuenta "
        "personal (Gmail, Outlook, Yahoo, iCloud, Proton, TripIt) se guarda siempre como source.",
        "items": {
            "type": "object",
            "properties": {"kind": {"type": "string", "enum": list(store.LINK_KINDS)},
                           "url": string("Enlace http o https, hasta 2048 caracteres")},
            "required": ["kind", "url"],
            "additionalProperties": False,
        },
    },
    "pdf": string(
        "PDF autorizado expresamente por el viajero, codificado en base64, máximo 4 MiB."
    ),
}
LEG_FIELDS = {k: v for k, v in BOOKING_FIELDS.items() if k != "pdf"}
MORE_LEGS = {"type": "array", "maxItems": 199, "description": "Tramos adicionales en orden, cada uno con sus viajeros. "
             "Todos los viajeros seleccionados podrán abrir el mismo billete y ver el localizador.",
             "items": {"type": "object", "properties": LEG_FIELDS, "required": ["kind", "date", "travelers"],
                       "additionalProperties": False}}
TRIP = string("Identificador del viaje, como lo devuelve list_trips.")
DAY = string("Fecha de inicio del viaje YYYY-MM-DD")
ZONE = string("Zona horaria IANA del viaje, por ejemplo Europe/Madrid")
TOOLS = {
    "list_trips": (
        "read",
        tool(
            "Lista tus viajes con su identificador, fechas, zona, tu papel y si eres quien lo creó.",
            {},
            [],
        ),
    ),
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
            "Registra una reserva aportada por el viajero. Selecciona los viajeros que podrán ver el billete. "
            "Con lectura, status review indica otros tramos con la misma fecha, ruta y viajeros, sin cotejar "
            "localizadores privados. Si es un cambio, usa propose_booking_change.",
            {"requestId": REQUEST, **BOOKING_FIELDS, "commonLocator": string("Localizador común si difiere del primero"),
             "confirmDistinct": string("Valor recibido en review. Úsalo solo si la persona confirma que es otra reserva."),
             "additionalLegs": MORE_LEGS},
            ["requestId", "kind", "date", "travelers"],
        ),
    ),
    "list_own_documents": (
        "contribute",
        tool("Consulta identificadores y versiones de los documentos que aportaste a este tramo. "
             "No incluye archivos ni datos de otros viajeros.", {"booking": BOOKING}, ["booking"]),
    ),
    "put_document": (
        "contribute",
        tool(
            "Añade un documento al tramo para ti y los viajeros indicados. Hasta 10 por persona y tramo. "
            "Para sustituir uno propio, confirma antes el archivo y los destinatarios con la persona.",
            {"requestId": REQUEST, "booking": BOOKING,
             "file": string("PDF, PNG o JPEG autorizado en base64. Máximo 4 MiB y 24 megapíxeles."),
             "name": string("Nombre con extensión, hasta 120 caracteres."),
             "travelers": {"type": "array", "minItems": 0, "items": {"type": "string"},
                           "description": "Viajeros del tramo con acceso. Lista vacía para que solo tú lo veas."},
             "replace": string("Identificador devuelto por list_own_documents."),
             "version": {"type": "integer", "minimum": 1, "description": "Versión actual si se sustituye."}},
            ["requestId", "booking", "file", "name", "travelers"],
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
    "propose_booking_change": (
        "contribute",
        tool(
            "Propone corregir o marcar como cancelado un tramo del itinerario. Consulta get_itinerary para "
            "obtener su revision. Para cancel no envíes campos de reserva. No modifica la reserva del proveedor. "
            "La agenda no cambia hasta que un revisor aprueba la propuesta.",
            {"requestId": REQUEST, "booking": BOOKING,
             "revision": {"type": "integer", "minimum": 0, "description": "Revisión actual del tramo"},
             "operation": {"type": "string", "enum": ["correct", "cancel"]},
             "reason": string("Motivo o fuente sin datos privados"),
             "time": string("Nueva hora de inicio o entrada en la zona del viaje HH:MM"),
             **{k: BOOKING_FIELDS[k] for k in ("date", "from", "to", "location", "arrive", "arriveDate",
                "checkOutDate", "flightNumber", "departureTimezone", "bagDropCloses", "bagDropDate", "departureTerminal",
                "arrivalTerminal", "departurePier", "arrivalPier", "ship", "trainNumber", "platform")}},
            ["requestId", "booking", "revision", "operation", "reason"],
        ),
    ),
    "propose_time": (
        "contribute",
        tool(
            "Propone un nuevo horario para revisión.",
            {
                "requestId": REQUEST,
                "booking": BOOKING,
                "time": string("Hora HH:MM o una cadena vacía para una estancia o traslado sin hora confirmada"),
                "date": string("Nueva fecha de inicio YYYY-MM-DD"),
                "arrive": string("Nueva hora de llegada, fin o devolución HH:MM"),
                "arriveDate": string("Fecha de llegada, fin o devolución YYYY-MM-DD"),
                "checkOutDate": string("Fecha de salida propuesta para un alojamiento YYYY-MM-DD"),
                "reason": string("Motivo o fuente"),
                "bagDropCloses": string("Cierre de equipaje HH:MM"),
                "bagDropDate": string("Fecha del cierre YYYY-MM-DD si es el día anterior, vacía si es el día del vuelo"),
            },
            ["requestId", "booking", "time", "reason"],
        ),
    ),
    "approve_change": (
        "review",
        tool(
            "Aplica la propuesta revisada y avisa a los viajeros. Si devuelve review, consulta el nuevo aviso antes de aprobarlo.",
            {"change": string("Identificador de la propuesta revisada"),
             "confirmBooking": string("Para cancelaciones, muestra antes el cambio y los viajeros afectados. "
                                      "Solo si la persona confirma, indica el id de la reserva que se cancela en TripPanel.")},
            ["change"],
        ),
    ),
    "create_trip": (
        "manage",
        tool(
            "Crea un viaje del que serás dueño y revisor. Si no indicas name, usa tu nombre en tu último viaje.",
            {
                "requestId": REQUEST,
                "title": string("Nombre del viaje"),
                "date": DAY,
                "timezone": ZONE,
                "name": string("Tu nombre dentro del viaje"),
            },
            ["requestId", "title", "date", "timezone"],
        ),
    ),
    "update_trip": (
        "manage",
        tool(
            "Cambia el nombre, la fecha de inicio o la zona de un viaje que creaste. "
            "La zona solo cambia mientras el viaje no tenga reservas, ideas ni importaciones.",
            {"title": string("Nuevo nombre"), "date": DAY, "timezone": ZONE},
            [],
        ),
    ),
    "delete_trip": (
        "delete",
        tool(
            "Borra un viaje que creaste, en dos pasos. Sin confirmation devuelve qué se borrará y un código; "
            "enséñaselo a la persona y repite la llamada con ese código solo si lo confirma. No se puede deshacer.",
            {"confirmation": string("Código devuelto por la primera llamada, válido 10 minutos")},
            [],
        ),
    ),
}
# Every tool except these acts on one trip and receives it as an argument.
ACCOUNT_TOOLS = {"list_trips", "create_trip"}
ANNOTATIONS = {
    "list_trips": {"readOnlyHint": True},
    "get_itinerary": {"readOnlyHint": True},
    "get_changes": {"readOnlyHint": True},
    "add_booking": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True},
    "list_own_documents": {"readOnlyHint": True},
    "put_document": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True},
    "import_email": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True},
    "propose_booking_change": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True},
    "propose_time": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True},
    "approve_change": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": False},
    "create_trip": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True},
    "update_trip": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True},
    "delete_trip": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": False},
}


def spec(name, account):
    """Esquema de la herramienta según el alcance: con el de cuenta, el viaje es obligatorio."""
    base = TOOLS[name][1]
    schema = base["inputSchema"]
    if name not in ACCOUNT_TOOLS:
        schema = {
            **schema,
            "properties": {"trip": TRIP, **schema["properties"]},
            "required": (["trip"] if account else []) + schema["required"],
        }
    return {**base, "inputSchema": schema, "annotations": {**ANNOTATIONS[name], "openWorldHint": False}}


def available(grant):
    return [name for name, (scope, _) in TOOLS.items() if scope in grant.visible]


def arguments_for(schema, args):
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
        elif k == "links":
            links = schema["properties"][k]
            if not isinstance(v, list) or len(v) > links["maxItems"]:
                raise store.Problem(400, "Indica como mucho un enlace de cada tipo: reserva, check-in, cómo llegar y fuente.")
            for link in v:
                check_arguments(links["items"], link)
        elif k == "travelers":
            if (
                not isinstance(v, list)
                or len(v) < schema["properties"][k].get("minItems", 1)
                or not all(isinstance(p, str) for p in v)
            ):
                raise store.Problem(400, "Indica los identificadores de los viajeros.")
        elif schema["properties"][k]["type"] == "integer":
            if type(v) is not int or v < schema["properties"][k]["minimum"]:
                if k == "revision":
                    raise store.Problem(400, "Falta la versión que estás editando.")
                if k == "version":
                    raise store.Problem(400, "Indica la versión del documento que quieres sustituir.")
                raise store.Problem(400, "Indica un número de plazas positivo.")
        elif not isinstance(v, str) or (
            "enum" in schema["properties"][k]
            and v not in schema["properties"][k]["enum"]
        ):
            raise store.Problem(400, "Argumento no válido.")


def fingerprint(args):
    return hashlib.sha256(
        json.dumps(args, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def list_trips(db, grant):
    return [
        {
            "id": r["id"],
            "title": r["title"],
            "date": r["day"],
            "timezone": r["zone"],
            "role": r["role"],
            "owner": r["owner"] == r["me"],
            "demo": bool(r["demo"]),
        }
        for r in db.execute(
            """SELECT t.*,m.id AS me,m.role FROM trips t JOIN members m ON m.trip=t.id
               WHERE m.session=? AND (? IS NULL OR t.id=?) ORDER BY t.rowid DESC""",
            (grant.principal, grant.trip, grant.trip),
        )
    ]


def create_trip(db, grant, args):
    key = (grant.id, "create_trip", args["requestId"])
    sha = fingerprint(args)
    old = db.execute(
        "SELECT sha,result FROM assistant_account_requests WHERE credential=? AND tool=? AND request=?",
        key,
    ).fetchone()
    if old:
        if old["sha"] != sha:
            raise store.Problem(409, "El requestId ya corresponde a otros datos.")
        return json.loads(old["result"])
    name = args.get("name") or (
        db.execute(
            """SELECT m.name FROM members m JOIN trips t ON t.id=m.trip
               WHERE m.session=? AND t.demo=0 ORDER BY t.rowid DESC LIMIT 1""",
            (grant.principal,),
        ).fetchone()
        or [""]
    )[0]
    if not name:
        raise store.Problem(400, "Indica tu nombre dentro del viaje en name.")
    trip = store.create_trip(db, grant.principal, {**args, "name": name})
    result = {"id": trip, "status": "created"}
    db.execute(
        "INSERT INTO assistant_account_requests VALUES(?,?,?,?,?)",
        (*key, sha, json.dumps(result)),
    )
    return result


def confirmation_code(grant, trip, expires):
    mac = hmac.new(
        grant.row["secret"].encode(), f"delete_trip:{trip}:{expires}".encode(), hashlib.sha256
    ).hexdigest()
    return f"{expires}.{mac[:32]}"


def delete_trip(db, grant, member, confirmation):
    trip = member["trip"]
    store.owner_only(db, trip, member, "delete")
    title = db.execute("SELECT title FROM trips WHERE id=?", (trip,)).fetchone()[0]
    now = int(time.time())
    if not confirmation:
        expires = now + CONFIRMATION
        return {
            "id": trip,
            "status": "confirmation_required",
            "title": title,
            "bookings": db.execute(
                "SELECT count(*) FROM bookings WHERE trip=?", (trip,)
            ).fetchone()[0],
            "losesAccess": [
                r["name"]
                for r in db.execute(
                    "SELECT name FROM members WHERE trip=? AND id<>? AND session IS NOT NULL ORDER BY rowid",
                    (trip, member["id"]),
                )
            ],
            "confirmation": confirmation_code(grant, trip, expires),
            "expires": expires,
        }
    expires = confirmation.partition(".")[0]
    if (
        not expires.isdigit()
        or not now <= int(expires) <= now + CONFIRMATION
        or not hmac.compare_digest(confirmation, confirmation_code(grant, trip, int(expires)))
    ):
        raise store.Problem(409, "El código de confirmación no es válido o ha caducado. Pide uno nuevo.")
    grants = db.execute(
        "SELECT * FROM assistant_credentials WHERE trip=? AND sealed IS NOT NULL", (trip,)
    ).fetchall()
    store.delete_trip(db, trip, member, title)
    grant.closing.extend(grants)
    return {"id": trip, "status": "deleted"}


def call(db, grant, name, args):
    if name not in TOOLS or TOOLS[name][0] not in grant.visible:
        raise store.Problem(
            403, "La credencial carece de permiso para esta herramienta."
        )
    scope = TOOLS[name][0]
    arguments_for(spec(name, grant.trip is None)["inputSchema"], args)
    # The trip only selects the member; it is not part of the request fingerprint.
    chosen = args.get("trip")
    args = {k: v for k, v in args.items() if k != "trip"}
    if name == "list_trips":
        return {"trips": list_trips(db, grant)}
    if name == "create_trip":
        return create_trip(db, grant, args)
    member = grant.member_for(db, chosen)
    trip = member["trip"]
    if scope not in ACCOUNT_SCOPES and scope not in GRANTS[member["role"]]:
        raise store.Problem(403, "Tu papel en este viaje no permite esta herramienta.")
    if name == "update_trip":
        return {"id": trip, **store.update_trip(db, trip, member, args)}
    if name == "delete_trip":
        return delete_trip(db, grant, member, args.get("confirmation"))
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
    if name == "list_own_documents":
        return booking_documents.own(db, trip, member, args["booking"])
    if name == "put_document":
        return booking_documents.put(db, trip, member, args)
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
        return store.approve(db, trip, member, args["change"], confirm_booking=args.get("confirmBooking")) or {
            "id": args["change"], "status": "applied"}
    request_id = args["requestId"]
    sha = fingerprint(args)
    identity = (trip, member["id"], name, request_id)
    old = db.execute(
        "SELECT sha,result FROM assistant_requests WHERE trip=? AND member=? AND tool=? AND request=?",
        identity,
    ).fetchone()
    if old:
        if old["sha"] != sha:
            raise store.Problem(409, "El requestId ya corresponde a otros datos.")
        result = json.loads(old["result"])
        if name in ("propose_time", "propose_booking_change") and "read" in grant.visible:
            # The receipt identifies the same proposal even if a newer revision closed it.
            change = db.execute("""SELECT c.status, b.data FROM changes c JOIN booking_records b
                                   ON b.trip=c.trip AND b.id=c.booking WHERE c.trip=? AND c.id=?""",
                                (trip, result["id"])).fetchone()
            if change and store.can_read(json.loads(change["data"]), member["id"]):
                result["status"] = change["status"]
        return result
    if name == "add_booking":
        try:
            id = store.new_booking(db, trip, member, args, source="assistant", check_existing="read" in grant.visible)
        except reservation_review.DuplicateBooking as exc:
            return {"status": "review", **exc.review}
        result = {"id": id, "status": "created", "source": "assistant"}
        if args.get("additionalLegs"):
            result["legIds"] = store.leg_ids(db, trip, id)
        # Tell the assistant how many links only the contributor will see, so it can say so.
        if sources := store.source_link_count(db, trip, result.get("legIds", [id])):
            result["sourceLinks"] = sources
    elif name == "propose_booking_change":
        result = reservation_review.propose(db, trip, member, args)
    elif name == "import_email":
        receipt = inbound.upload(db, trip, member, args["eml"])
        result = {"id": receipt["id"], "status": "received"}
    else:
        id = store.propose(db, trip, member, args)
        result = {"id": id, "status": "pending"}
    db.execute(
        "INSERT INTO assistant_requests VALUES(?,?,?,?,?,?)",
        (*identity, sha, json.dumps(result)),
    )
    return result


def rpc(db, grant, body):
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
            "serverInfo": {"name": "TripPanel", "version": "0.2.0"},
            "instructions": (
                "Usa list_trips para conocer tus viajes y su identificador. "
                "Antes de borrar un viaje, enseña a la persona el resumen de delete_trip."
            ),
        }
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {
            "tools": [
                {"name": name, **spec(name, grant.trip is None)} for name in available(grant)
            ]
        }
    elif method == "tools/call":
        name = params.get("name")
        if not isinstance(name, str) or name not in TOOLS:
            return error(-32602, "Herramienta desconocida.")
        db.execute("SAVEPOINT mcp_call")
        try:
            item = call(db, grant, name, params.get("arguments", {}))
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
