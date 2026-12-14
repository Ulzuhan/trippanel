package domain

import (
	"maps"
	"regexp"
	"slices"
)

type mcpTool struct {
	name, scope, description string
	properties               M
	required                 []string
	destructive              bool
}

func stringArg(description string) M { return M{"type": "string", "description": description} }
func enumArg(values ...string) M     { return M{"type": "string", "enum": values} }
func integerArg(minimum int, description string) M {
	return M{"type": "integer", "minimum": minimum, "description": description}
}
func objectSchema(properties M, required []string) M {
	return M{"type": "object", "properties": properties, "required": required, "additionalProperties": false}
}

func toolDefinitions() []mcpTool {
	request := stringArg("Identificador estable de la operación. Reutilízalo al reintentar la misma petición.")
	booking := stringArg("Identificador de la reserva en el itinerario.")
	date := stringArg("Fecha de inicio del viaje YYYY-MM-DD")
	zone := stringArg("Zona horaria IANA del viaje, por ejemplo Europe/Madrid")
	leg := M{
		"kind":      enumArg("activity", "car", "cruise", "ferry", "flight", "restaurant", "stay", "train", "transfer"),
		"date":      stringArg("Fecha en la zona del viaje YYYY-MM-DD"),
		"travelers": M{"type": "array", "items": M{"type": "string"}, "minItems": 1},
		"from":      stringArg("Origen del transporte u oficina de recogida del coche"), "to": stringArg("Destino del transporte u oficina de devolución del coche"),
		"depart": stringArg("Hora de salida o inicio de la reserva HH:MM"), "arrive": stringArg("Hora de llegada o fin de la reserva HH:MM"),
		"arriveDate": stringArg("Fecha de llegada o fin si cambia el día"), "flightNumber": stringArg("Número de vuelo"),
		"departureTimezone": stringArg("Zona IANA del aeropuerto de salida. Los horarios se introducen en la zona del viaje."),
		"ship":              stringArg("Nombre del barco del crucero"), "cabin": stringArg("Camarote privado de esta etapa"),
		"trainNumber": stringArg("Número o servicio de tren"), "platform": stringArg("Andén de salida"),
		"departureTerminal": stringArg("Terminal de salida"), "arrivalTerminal": stringArg("Terminal de llegada"),
		"departurePier": stringArg("Muelle de salida"), "arrivalPier": stringArg("Muelle de llegada"),
		"baggageAllowance": stringArg("Equipaje incluido en el billete de vuelo o ferry, privado de la reserva"),
		"seat":             stringArg("Coche y asiento privados"), "pickupInstructions": stringArg("Instrucciones privadas de recogida del coche"),
		"returnInstructions": stringArg("Instrucciones privadas de devolución del coche"), "bagDropCloses": stringArg("Cierre de equipaje HH:MM"),
		"bagDropDate":  stringArg("Fecha del cierre de equipaje YYYY-MM-DD si es el día anterior, en la zona del viaje"),
		"location":     stringArg("Nombre compartido del restaurante, actividad o lugar de estancia"),
		"address":      stringArg("Dirección o punto de encuentro privado de un restaurante o actividad"),
		"partySize":    integerArg(1, "Número privado de plazas reservadas"),
		"checkIn":      stringArg("Hora de entrada HH:MM. Omitir si está pendiente de confirmar."),
		"checkOutDate": stringArg("Fecha de salida del alojamiento YYYY-MM-DD"),
		"provider":     stringArg("Operador"), "locator": stringArg("Localizador privado autorizado por la persona"),
		"note": stringArg("Nota privada"), "url": stringArg("Enlace privado a la reserva, http o https, hasta 2048 caracteres. Equivale a links con kind booking."),
		"links": M{"type": "array", "maxItems": 4, "description": "Enlaces privados para el autor y sus viajeros. Como máximo uno de cada tipo. Los de buzón o cuenta se guardan como source y solo los ve el autor.",
			"items": objectSchema(M{"kind": enumArg("booking", "checkin", "directions", "source"), "url": stringArg("Enlace http o https, hasta 2048 caracteres")}, []string{"kind", "url"})},
	}
	add := maps.Clone(leg)
	add["requestId"] = request
	add["pdf"] = stringArg("PDF autorizado expresamente por el viajero, codificado en base64, máximo 4 MiB.")
	add["commonLocator"] = stringArg("Localizador común si difiere del primero")
	add["confirmDistinct"] = stringArg("Valor recibido en review. Úsalo solo si la persona confirma que es otra reserva.")
	add["additionalLegs"] = M{"type": "array", "maxItems": 199, "description": "Tramos adicionales en orden, cada uno con sus viajeros. Todos los seleccionados podrán abrir el mismo billete y ver el localizador.", "items": objectSchema(leg, []string{"kind", "date", "travelers"})}
	change := M{"requestId": request, "booking": booking, "revision": integerArg(0, "Revisión actual del tramo"), "operation": enumArg("correct", "cancel"),
		"reason": stringArg("Motivo o fuente sin datos privados"), "time": stringArg("Nueva hora de inicio o entrada en la zona del viaje HH:MM")}
	for _, k := range []string{"date", "from", "to", "location", "arrive", "arriveDate", "checkOutDate", "flightNumber", "departureTimezone", "bagDropCloses", "bagDropDate", "departureTerminal", "arrivalTerminal", "departurePier", "arrivalPier", "ship", "trainNumber", "platform"} {
		change[k] = leg[k]
	}
	schedule := M{"requestId": request, "booking": booking, "time": stringArg("Hora HH:MM o una cadena vacía para una estancia o traslado sin hora confirmada"), "reason": stringArg("Motivo o fuente")}
	for _, k := range []string{"date", "arrive", "arriveDate", "checkOutDate", "bagDropCloses", "bagDropDate"} {
		schedule[k] = leg[k]
	}
	return []mcpTool{
		{"list_trips", "read", "Lista tus viajes con su identificador, fechas, zona, tu papel y si eres quien lo creó.", M{}, []string{}, false},
		{"get_itinerary", "read", "Consulta horarios y viajeros del viaje autorizado.", M{}, []string{}, false},
		{"get_changes", "read", "Consulta cambios de las reservas a las que tienes acceso, incluidos valores anteriores y propuestos.", M{}, []string{}, false},
		{"add_booking", "contribute", "Registra una reserva aportada por el viajero. Elige los viajeros que podrán ver el billete. Con lectura, status review indica otros tramos con la misma fecha, ruta y viajeros, sin cotejar localizadores privados. Si es un cambio, usa propose_booking_change.", add, []string{"requestId", "kind", "date", "travelers"}, false},
		{"list_own_documents", "contribute", "Consulta identificadores y versiones de tus documentos del tramo. No incluye archivos ni datos de otros viajeros.", M{"booking": booking}, []string{"booking"}, false},
		{"put_document", "contribute", "Añade un documento al tramo para ti y los viajeros indicados. Hasta 10 por persona y tramo. Para sustituir uno propio, confirma antes el archivo y los destinatarios con la persona.",
			M{"requestId": request, "booking": booking, "file": stringArg("PDF, PNG o JPEG autorizado en base64. Máximo 4 MiB y 24 megapíxeles."), "name": stringArg("Nombre con extensión, hasta 120 caracteres."),
				"travelers": M{"type": "array", "minItems": 0, "items": M{"type": "string"}, "description": "Viajeros del tramo con acceso. Lista vacía para que solo tú lo veas."},
				"replace":   stringArg("Identificador devuelto por list_own_documents."), "version": integerArg(1, "Versión actual si se sustituye.")}, []string{"requestId", "booking", "file", "name", "travelers"}, true},
		{"import_email", "contribute", "Importa el correo elegido por el viajero en su bandeja personal del viaje. Usa el EML original para cotejar la reserva y sus adjuntos. Devuelve el identificador del recibo.", M{"requestId": request, "eml": stringArg("Mensaje EML completo en base64, máximo 4 MiB antes de codificar.")}, []string{"requestId", "eml"}, false},
		{"propose_booking_change", "contribute", "Propone corregir o cancelar un tramo. Consulta get_itinerary para obtener su revision. Para cancel no envíes campos de reserva. No modifica la reserva del proveedor. La agenda cambia cuando un revisor aprueba la propuesta.", change, []string{"requestId", "booking", "revision", "operation", "reason"}, false},
		{"propose_time", "contribute", "Propone un nuevo horario para revisión.", schedule, []string{"requestId", "booking", "time", "reason"}, false},
		{"approve_change", "review", "Aplica la propuesta revisada y avisa a los viajeros. Si devuelve review, consulta el nuevo aviso antes de aprobarlo.",
			M{"change": stringArg("Identificador de la propuesta revisada"), "confirmBooking": stringArg("Para cancelaciones, muestra antes el cambio y los viajeros afectados. Solo si la persona confirma, indica el id de la reserva que se cancela en TripPanel.")}, []string{"change"}, true},
		{"create_trip", "manage", "Crea un viaje del que serás dueño y revisor. Si omites name, usa tu nombre en tu último viaje.", M{"requestId": request, "title": stringArg("Nombre del viaje"), "date": date, "timezone": zone, "name": stringArg("Tu nombre dentro del viaje")}, []string{"requestId", "title", "date", "timezone"}, false},
		{"update_trip", "manage", "Cambia nombre, inicio o zona de un viaje que creaste. La zona solo cambia sin reservas, ideas ni importaciones.", M{"title": stringArg("Nuevo nombre"), "date": date, "timezone": zone}, []string{}, false},
		{"delete_trip", "delete", "Borra un viaje que creaste, en dos pasos. Sin confirmation devuelve el resumen y un código. Enséñaselo a la persona y repite la llamada con ese código solo si lo confirma. No se puede deshacer.", M{"confirmation": stringArg("Código de la primera llamada, válido 10 minutos")}, []string{}, true},
	}
}

var mcpTools = toolDefinitions()
var mcpRequestID = regexp.MustCompile(`^[a-zA-Z0-9_.:-]{1,120}$`)

func (t mcpTool) schema(wide bool) M {
	props := maps.Clone(t.properties)
	required := t.required
	if t.name != "list_trips" && t.name != "create_trip" {
		props["trip"] = stringArg("Identificador del viaje, como lo devuelve list_trips.")
		if wide {
			required = append([]string{"trip"}, required...)
		}
	}
	return objectSchema(props, required)
}

func (t mcpTool) spec(wide bool) M {
	readOnly := t.scope == "read" || t.name == "list_own_documents"
	annotations := M{"readOnlyHint": readOnly, "openWorldHint": false}
	if !readOnly {
		annotations["destructiveHint"] = t.destructive
		annotations["idempotentHint"] = t.name != "approve_change" && t.name != "delete_trip"
	}
	return M{"name": t.name, "description": t.description, "inputSchema": t.schema(wide), "annotations": annotations}
}

func validateToolArgs(schema M, raw any) M {
	const invalid = "Comprueba los argumentos requeridos de la herramienta."
	args, ok := raw.(M)
	if !ok {
		fail(400, invalid)
	}
	for _, k := range schema["required"].([]string) {
		if _, present := args[k]; !present {
			fail(400, invalid)
		}
	}
	props := schema["properties"].(M)
	for k, v := range args {
		spec, ok := props[k].(M)
		if !ok {
			fail(400, invalid)
		}
		switch spec["type"] {
		case "array":
			list, ok := v.([]any)
			if k == "travelers" {
				const message = "Indica los identificadores de los viajeros."
				if !ok || len(list) < num(spec["minItems"]) {
					fail(400, message)
				}
				for _, id := range list {
					if _, ok := id.(string); !ok {
						fail(400, message)
					}
				}
				continue
			}
			if !ok || len(list) > num(spec["maxItems"]) {
				if k == "links" {
					fail(400, "Indica como mucho un enlace de cada tipo: reserva, check-in, cómo llegar y fuente.")
				}
				fail(400, "Indica hasta 200 tramos por reserva.")
			}
			for _, item := range list {
				validateToolArgs(spec["items"].(M), item)
			}
		case "integer":
			n, ok := v.(float64)
			if !ok || n != float64(num(v)) || num(v) < num(spec["minimum"]) {
				if k == "revision" {
					fail(400, "Falta la versión que estás editando.")
				}
				if k == "version" {
					fail(400, "Indica la versión del documento que quieres sustituir.")
				}
				fail(400, "Indica un número de plazas positivo.")
			}
		default:
			s, ok := v.(string)
			choices, _ := spec["enum"].([]string)
			if !ok || choices != nil && !slices.Contains(choices, s) {
				fail(400, "Argumento no válido.")
			}
			if k == "requestId" && !mcpRequestID.MatchString(s) {
				fail(400, "Indica un requestId estable de hasta 120 caracteres.")
			}
		}
	}
	return args
}
