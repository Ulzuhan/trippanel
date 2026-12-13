"""Idioma de la interfaz: el español es el idioma de origen y el inglés, la traducción.

Cada texto en español es la clave de su traducción, así que lo que no está
traducido se muestra en español. El idioma lo elige la persona: `?lang=en` o
`?lang=es` en la portada deja la cookie `tp_lang`. El servidor no mira
`Accept-Language`, para que el idioma del navegador no cambie nada sin pedirlo.
"""

import json
import re
from contextlib import contextmanager
from contextvars import ContextVar
from functools import lru_cache
from pathlib import Path
from urllib.parse import parse_qs

LANGS = ("es", "en")
DEFAULT = "es"
COOKIE = "tp_lang"
COOKIE_TTL = 365 * 24 * 3600
PAGE_LANG = '<html lang="es">'
PAGE_SCRIPT = '<script src="/i18n.js" defer></script>'

# Mensajes del servidor en inglés. Clave: el texto en español tal como lo escribe
# el código; si el mensaje lleva {variables}, la plantilla sin rellenar. Incluye los
# textos fijos de web/index.html (PAGE_TEXTS), que se traducen en el servidor.
EN = {
    "Billetes seleccionados · {n}": "Selected tickets · {n}",
    "Para abrir un billete, busca su número en la carpeta adjuntos junto a esta agenda.": "To open a ticket, find its file number in the adjuntos folder next to this itinerary.",
    "Esta copia no se actualiza sola. Si cambia el viaje, descarga otra.": "This copy does not update automatically. Download a new copy if your plans change.",
    "Abre Hoy en TripPanel para consultar tu reserva de {type}.": "Open Today in TripPanel to check your {type} booking.",
    "Abre TripPanel para iniciar una sesión local.": "Open TripPanel to start a local session.",
    "Abrir el billete de ferry de ejemplo": "Open the example ferry ticket",
    "Acceso a TripPanel": "TripPanel sign-in",
    "Acción de carpeta desconocida.": "Unknown folder action.",
    "Account anuncia otro emisor.": "Account reports a different issuer.",
    "Account ha acreditado otra cuenta. Entra con la misma cuenta que usas en TripPanel.": "Account has confirmed a different account. Sign in with the same account you use in TripPanel.",
    "Account ha cerrado esta sesión.": "Account has ended this session.",
    "Account no está configurado.": "Account is not set up.",
    "Account no ha acreditado el acceso solicitado.": "Account has not confirmed the requested access.",
    "Account no ha autorizado el acceso.": "Account has not authorised access.",
    "Account no ha entregado un acceso renovable. Inténtalo de nuevo.": "Account has not issued renewable access. Try again.",
    "Account no pudo completar la verificación. Vuelve a iniciar sesión.": "Account could not complete the verification. Sign in again.",
    "Account no responde. Vuelve a intentarlo en unos minutos.": "Account is not responding. Try again in a few minutes.",
    "Actual": "Current",
    "Aplicaciones de KaiCorp Labs": "KaiCorp Labs apps",
    "Cuenta": "Account",
    "Códigos QR dinámicos": "Dynamic QR codes",
    "Enlaces cortos privados": "Privacy short links",
    "Envíos de archivos cifrados": "Encrypted file drops",
    "Gastos compartidos": "Shared expenses",
    "Hecho por": "Built by",
    "Herramientas de imagen": "Image tools",
    "Itinerarios de grupo": "Group travel itineraries",
    "Privacidad": "Privacy",
    "Secretos de un solo uso": "One-time secrets",
    "Servicios de KaiCorp Labs": "KaiCorp Labs services",
    "Tu cuenta": "Your account",
    "actividad": "activity",
    "Actividad": "Activity",
    "Actualiza el buzón antes de continuar.": "Refresh the mailbox before you continue.",
    "Actualizado el {date}": "Updated on {date}",
    "Adjunta el billete compartido una sola vez.": "Attach the shared ticket only once.",
    "Adjunto no disponible.": "Attachment not available.",
    "Adjunto no válido.": "Invalid attachment.",
    "Algún preparativo ya no está disponible.": "One or more checklist items are no longer available.",
    "alojamiento": "accommodation",
    "Alojamiento": "Accommodation",
    "Andén {platform}": "Platform {platform}",
    "Andén: {platform}": "Platform: {platform}",
    "Archivo de lote no válido.": "Invalid batch file.",
    "Archivo del lote no disponible.": "Batch file not available.",
    "Archivo EML no válido.": "Invalid EML file.",
    "Archivo no válido.": "Invalid file.",
    "Argumento no válido.": "Invalid argument.",
    "Aviso contradictorio": "Conflicting notice",
    "Aviso de cierre de sesión no válido.": "Invalid sign-out notice.",
    "Aviso de cierre no válido.": "Invalid sign-out notice.",
    "Aún no hay reservas.": "No bookings yet.",
    "Barco: {ship}": "Ship: {ship}",
    "Billete": "Ticket",
    "Billete anterior al cambio": "Ticket from before the change",
    "Billete no disponible.": "Ticket not available.",
    "Solo puedes compartir el documento con viajeros de esta reserva.": "You can only share the document with travellers on this booking.",
    "Indica la versión del documento que quieres sustituir.": "Specify the version of the document you want to replace.",
    "El documento ha cambiado. Abre la reserva de nuevo.": "The document has changed. Open the booking again.",
    "Ya has añadido 10 documentos a este tramo. Sustituye uno para continuar.": "You have already added 10 documents to this leg. Replace one to continue.",
    "Comprueba el nombre y la extensión del archivo PDF, PNG o JPEG.": "Check the name and extension of the PDF, PNG or JPEG file.",
    "Billete reenviado": "Resent ticket",
    "billete.{ext}": "ticket.{ext}",
    "Cada enlace necesita un tipo conocido y una dirección.": "Each link needs a known kind and an address.",
    "Camarote": "Cabin",
    "Cambio confirmado en TripPanel": "Change confirmed in TripPanel",
    "Campo no válido.": "Invalid field.",
    "Campos de idea no válidos.": "Invalid idea fields.",
    "Cargando el viaje…": "Loading the trip…",
    "Cartera no disponible.": "Wallet not available.",
    "Cartografía de Natural Earth · líneas entre paradas": "Natural Earth cartography · lines between stops",
    "Cierre de equipaje": "Bag drop closes",
    "Cierre de equipaje {time}": "Bag drop closes {time}",
    "coche de alquiler": "hire car",
    "Coche de alquiler": "Rental car",
    "Coche y asiento": "Coach and seat",
    "Compartido contigo": "Shared with you",
    "Compartido por ti": "Shared by you",
    "Compartidos": "Shared",
    "Completa los campos obligatorios.": "Fill in the required fields.",
    "Comprueba el año, el estado y la página del historial.": "Check the year, status and page of the history.",
    "Comprueba el día de la idea.": "Check the day for the idea.",
    "Comprueba el estado de este vuelo.": "Check the status of this flight.",
    "Comprueba el nombre, el formato y la huella del archivo.": "Check the file's name, format and fingerprint.",
    "Comprueba el tamaño de los archivos del lote.": "Check the size of the files in the batch.",
    "Comprueba el tipo y la versión de la cartera.": "Check the wallet type and version.",
    "Comprueba el título de la nota.": "Check the title of the note.",
    "Comprueba el UID, las fechas y la zona horaria IANA del evento.": "Check the event's UID, dates and IANA time zone.",
    "Comprueba la antelación y las categorías de aviso.": "Check the advance notice and notice categories.",
    "Comprueba la fecha de la nota.": "Check the date of the note.",
    "Comprueba la fecha de salida del alojamiento.": "Check the check-out date.",
    "Comprueba la fecha del coste.": "Check the date of the cost.",
    "Comprueba la fecha del horario.": "Check the schedule date.",
    "Comprueba la fecha del preparativo.": "Check the date of the checklist item.",
    "Comprueba la fecha y la hora de llegada.": "Check the arrival date and time.",
    "Comprueba la fecha y la zona horaria.": "Check the date and the time zone.",
    "Comprueba la latitud y la longitud.": "Check the latitude and longitude.",
    "Comprueba la lista y su visibilidad.": "Check the list and its visibility.",
    "Comprueba la zona horaria del aeropuerto de salida.": "Check the departure airport time zone.",
    "Comprueba la zona y la fecha del cierre de equipaje en la fuente antes de introducirlo.": "Check the time zone and date of bag drop closing in the source before entering it.",
    "Comprueba las cabeceras del CSV. Debe haber columnas de reserva sin repetir.": "Check the CSV headers. There must be booking columns with no duplicates.",
    "Comprueba las columnas de reserva y el máximo de 24.000 caracteres por fila.": "Check the booking columns and the limit of 24,000 characters per row.",
    "Comprueba los argumentos requeridos de la herramienta.": "Check the tool's required arguments.",
    "Comprueba que el archivo sea el pase .pkpass original y esté íntegro.": "Check that the file is the original .pkpass pass and is intact.",
    "Conexión": "Connection",
    "Conexión no disponible.": "Connection not available.",
    "Confirma cada tramo del itinerario previsto por separado.": "Confirm each leg of the planned itinerary separately.",
    "Copia del {date} · Horarios en {zone}": "Copy as of {date} · Times in {zone}",
    "Correo no disponible.": "Email not available.",
    "Correo sin asunto": "Email without subject",
    "Coste no disponible.": "Cost not available.",
    "Costes del viaje": "Trip costs",
    "Credencial suspendida. Vuelve a crearla desde TripPanel con Account.": "Credential suspended. Create it again from TripPanel with Account.",
    "crucero": "cruise",
    "Crucero": "Cruise",
    "Demasiadas partes MIME.": "Too many MIME parts.",
    "Demasiados filtros de historial.": "Too many history filters.",
    "Desconecta primero la carpeta actual.": "Disconnect the current folder first.",
    "Destinatario no disponible.": "Recipient not available.",
    "Destino: {place}": "To: {place}",
    "Devolución": "Drop-off",
    "Dirección o punto de encuentro": "Address or meeting point",
    "Discovery de Account incompleto.": "Account discovery is incomplete.",
    "Documento {format}": "{format} document",
    "Duración del traslado pendiente": "Transfer time not estimated yet",
    "Duración {minutes} min": "Duration {minutes} min",
    "Día del viaje": "Trip day",
    "Editar idea": "Edit idea",
    "ejemplo-ferry.pdf": "ferry-example.pdf",
    "El administrador aún debe configurar el dominio de recepción.": "The administrator still needs to set up the receiving domain.",
    "El administrador debe configurar el correo de salida.": "The administrator needs to set up outgoing email.",
    "El administrador debe configurar Web Push.": "The administrator needs to set up Web Push.",
    "El almacén de viajes no está disponible.": "Trip storage is not available.",
    "El archivo contiene un cambio de preparativo no válido.": "The file contains an invalid checklist change.",
    "El archivo corresponde a una revisión posterior de la reserva.": "The file is from a later revision of the booking.",
    "El archivo debe contener los cambios de una idea.": "The file must contain the changes to one idea.",
    "El archivo debe contener los horarios modificados de esta reserva.": "The file must contain the changed times for this booking.",
    "El archivo debe pertenecer a este viaje y a tu perfil.": "The file must belong to this trip and your profile.",
    "El archivo debe ser texto UTF-8 de hasta 512 KiB.": "The file must be UTF-8 text of up to 512 KiB.",
    "El archivo incluye un horario sin modificar.": "The file includes a time that has not changed.",
    "El archivo no contiene cambios de preparativos.": "The file contains no checklist changes.",
    "El archivo no contiene reservas.": "The file has no bookings.",
    "El buzón de ejemplo solo existe en el viaje ficticio.": "The example mailbox only exists in the example trip.",
    "El calendario contiene demasiados componentes anidados.": "The calendar has too many nested components.",
    "El calendario contiene un componente incompleto.": "The calendar has an incomplete component.",
    "El calendario o tabla debe estar en UTF-8.": "The calendar or spreadsheet must be in UTF-8.",
    "El cliente debe aceptar JSON y eventos de servidor.": "The client must accept JSON and server-sent events.",
    "El contenido ha cambiado. Crea un lote con el nuevo archivo.": "The contents have changed. Create a batch with the new file.",
    "El contenido no coincide con la extensión del documento.": "The contents do not match the document's file extension.",
    "El correo debe ocupar como máximo 4 MiB.": "The email must be 4 MiB or smaller.",
    "El correo no contiene texto ni billetes compatibles.": "The email has no text or supported tickets.",
    "El correo ya se guardó con otra clasificación.": "The email was already saved with a different classification.",
    "El coste ha cambiado. Revisa la versión actual.": "The cost has changed. Check the current version.",
    "El código de confirmación no es válido o ha caducado. Pide uno nuevo.": "The confirmation code is invalid or has expired. Request a new one.",
    "El código no coincide o ha caducado.": "The code does not match or has expired.",
    "El documento supera los 4 MiB.": "The document is larger than 4 MiB.",
    "El enlace no está disponible.": "The link is not available.",
    "El equipaje debe cerrar antes de la salida.": "Bag drop must close before departure.",
    "El estado personal ha cambiado en otro dispositivo.": "Your personal status has changed on another device.",
    "El evento supera los 24.000 caracteres.": "The event exceeds 24,000 characters.",
    "El exportador indica que este viaje no tiene reservas.": "The exporter reports that this trip has no bookings.",
    "El final debe ser posterior al inicio de la reserva.": "The end must be after the start of the booking.",
    "El grupo de Alex tiene 25 minutos entre el ferry y el cierre de equipaje. El vuelo de Luz sigue a las 15:40.": "Alex's group has 25 minutes between the ferry and bag drop closing. Luz's flight is still at 15:40.",
    "El horario cambió durante la revisión. Compara los valores de nuevo.": "The schedule changed while you were reviewing it. Compare the values again.",
    "El horario coincide con el vigente.": "The schedule matches the current one.",
    "El horario de origen del archivo no coincide con esa revisión.": "The original schedule in the file does not match that revision.",
    "El horario de una reserva ha cambiado. Vuelve a abrir el viaje.": "A booking's schedule has changed. Open the trip again.",
    "El intento de acceso ha caducado.": "The sign-in attempt has expired.",
    "El intento de acceso ha finalizado. Vuelve a entrar.": "The sign-in attempt has ended. Sign in again.",
    "El intento de acceso no corresponde a este navegador.": "The sign-in attempt does not belong to this browser.",
    "El mapa disponible no tiene una ruta en coche entre estas paradas.": "The available map has no driving route between these stops.",
    "El motor de rutas no está configurado.": "The routing engine is not set up.",
    "El motor de rutas no está disponible. Puedes introducir tu estimación.": "The routing engine is not available. You can enter your own estimate.",
    "El motor devolvió una tabla de tiempos no válida.": "The routing engine returned an invalid table of travel times.",
    "El navegador ya tiene otro perfil asociado a estos avisos.": "This browser already has another profile linked to these notices.",
    "El número de vuelo debe ser distinto del localizador privado.": "The flight number must be different from the private booking reference.",
    "El original ya está en la reserva.": "The original is already in the booking.",
    "El PDF debe ocupar como máximo 4 MiB.": "The PDF must be 4 MiB or smaller.",
    "El preparativo ha cambiado. Revisa la versión actual.": "The checklist item has changed. Check the current version.",
    "El proveedor devolvió identificadores de carpeta no válidos.": "The provider returned invalid folder identifiers.",
    "El proveedor devolvió una lista de correos incoherente.": "The provider returned an inconsistent list of emails.",
    "El proveedor IMAP no está disponible para esta conexión.": "The IMAP provider is not available for this connection.",
    "El proveedor no entregó el correo completo.": "The provider did not deliver the full email.",
    "El proveedor no identifica la edición de esta carpeta.": "The provider does not identify this folder's version.",
    "El proveedor no indicó el tamaño del correo.": "The provider did not report the email's size.",
    "El proveedor no permite abrir esa carpeta en modo de lectura.": "The provider does not allow that folder to be opened read-only.",
    "El proveedor no pudo enumerar los correos.": "The provider could not list the emails.",
    "El proveedor rechazó el acceso. Comprueba el usuario y la contraseña de aplicación.": "The provider refused access. Check the username and app password.",
    "El requestId ya corresponde a otros datos.": "This requestId is already used for different data.",
    "El servicio push de este navegador no está admitido.": "This browser's push service is not supported.",
    "El servidor de correo devolvió un bloque demasiado grande.": "The mail server returned a block that is too large.",
    "El servidor de correo no completó la lectura.": "The mail server did not complete the read.",
    "El tipo del adjunto no coincide con su contenido.": "The attachment type doesn't match its content.",
    "El token de acceso no corresponde a la identidad.": "The access token does not match the identity.",
    "El tramo ya se ha quitado del plan.": "The leg has already been removed from the plan.",
    "El trayecto calculado supera las 24 horas de esta conexión.": "The calculated journey exceeds this connection's 24-hour limit.",
    "El viaje de ejemplo no se puede editar.": "The example trip can't be edited.",
    "Elige de dos a diez paradas.": "Choose between two and ten stops.",
    "Elige el horario que quieres conservar para cada conflicto.": "Choose the time you want to keep for each conflict.",
    "Elige el inicio, el destino y hasta ocho visitas intermedias.": "Choose the start, the destination and up to eight visits in between.",
    "Elige el valor que quieres conservar para cada conflicto.": "Choose the value you want to keep for each conflict.",
    "Elige una alerta de precio o de asiento.": "Choose a price or seat alert.",
    "Endpoint de Account fuera del origen configurado.": "Account endpoint outside the configured origin.",
    "Entrada": "Check-in",
    "Entrega aplazada hasta renovar el acceso a TripPanel.": "Delivery deferred until access to TripPanel is renewed.",
    "Equipaje": "Packing",
    "Equipaje incluido": "Baggage included",
    "Es una salida de hotel. Revisa la fecha en la entrada de la estancia.": "This is a hotel check-out. Check the date in the stay's check-in entry.",
    "Esa persona ya se ha unido o no pertenece al viaje.": "That person has already joined or isn't part of the trip.",
    "Escala en {place} · siguiente salida {departure}": "Port call in {place} · next departure {departure}",
    "Escribe el nombre exacto del viaje para borrarlo.": "Type the exact name of the trip to delete it.",
    "Escribe una nota de hasta 8.000 caracteres.": "Write a note of up to 8,000 characters.",
    "Espacio insuficiente para generar la exportación.": "Not enough space to create the export.",
    "Espera antes de solicitar otro código.": "Wait before requesting another code.",
    "Esta cuenta necesita acceso al grupo de TripPanel.": "This account needs access to the TripPanel group.",
    "Esta idea ya se creó y cambió. Descarga una copia actual para editarla.": "This idea has already been created and changed. Download a current copy to edit it.",
    "Esta solicitud ya creó otro viaje.": "This request already created another trip.",
    "Este correo ya está clasificado.": "This email has already been classified.",
    "Este coste ya se ha eliminado.": "This cost has already been deleted.",
    "Este preparativo se ha eliminado.": "This checklist item has been deleted.",
    "Este servicio MCP recibe solicitudes por POST.": "This MCP service accepts POST requests.",
    "Este tramo ya se confirmó. Revisa la reserva guardada.": "This leg has already been confirmed. Check the saved booking.",
    "Este viaje ya tiene ocho dispositivos para este viajero.": "This trip already has eight devices for this traveller.",
    "Este vuelo aún no ha salido según su horario.": "According to its schedule, this flight has not departed yet.",
    "Evento cancelado.": "Event cancelled.",
    "Evento {n}": "Event {n}",
    "Falta el final del calendario.": "The end of the calendar is missing.",
    "Falta la versión que estás editando.": "The version you're editing is missing.",
    "Fecha de llegada no válida.": "Invalid arrival date.",
    "Fecha no válida.": "Invalid date.",
    "ferry": "ferry",
    "Ferry": "Ferry",
    "Fila {n}": "Row {n}",
    "Filtro del historial no válido.": "Invalid history filter.",
    "Fin": "End",
    "Fin de facturación: ": "Check-in closes: ",
    "Fuente no disponible.": "Source not available.",
    "Grupo": "Group",
    "Guarda cada cambio en un archivo antes de cerrar la copia. Al recuperar la conexión, abre Viaje → Ideas → Importar idea editada.": "Save each change to a file before closing the copy. Once you are back online, open Trip → Ideas → Import edited idea.",
    "Guarda cada nota editada antes de cerrar la copia. Al volver a tener red, abre Notas del viaje y selecciona Importar nota editada.": "Save each edited note before closing the copy. Once you are back online, open Trip notes and select Import edited note.",
    "Guardar billete anterior al cambio": "Save ticket from before the change",
    "Guardar billete {ext}": "Save {ext} ticket",
    "Guardar cambio de esta nota": "Save changes to this note",
    "Guardar cambios de preparativos": "Save checklist changes",
    "Has seleccionado gastos de Tripsy. Exporta el CSV desde el itinerario del viaje.": "You have selected Tripsy expenses. Export the CSV from the trip's itinerary.",
    "Hay contenido fuera del calendario.": "There is content outside the calendar.",
    "Hay otra carpeta en lectura. Inténtalo en un momento.": "Another folder is being read. Try again in a moment.",
    "Hay otros archivos en proceso. Puedes continuar el envío en un momento.": "Other files are being processed. You can continue the upload in a moment.",
    "Hay otros documentos en proceso. Vuelve a intentarlo en un momento.": "Other documents are being processed. Try again in a moment.",
    "Hay preparativos repetidos.": "There are duplicate checklist items.",
    "Hora pendiente": "Time to be confirmed",
    "Horarios solapados": "Overlapping times",
    "Idea compartida no disponible.": "Shared idea not available.",
    "Idea no disponible para este perfil.": "Idea not available for this profile.",
    "Idea no disponible.": "Idea not available.",
    "Ideas del viaje": "Trip ideas",
    "Identificador de copia no válido.": "Invalid copy ID.",
    "Identificador de coste no válido.": "Invalid cost ID.",
    "Identificador de dispositivo no válido.": "Invalid device ID.",
    "Identificador de idea no válido.": "Invalid idea ID.",
    "Identificador de nota no válido.": "Invalid note ID.",
    "Identificador de preparativo no válido.": "Invalid checklist item ID.",
    "Identificador de solicitud no válido.": "Invalid request ID.",
    "Identificador de viaje no válido.": "Invalid trip ID.",
    "Idioma": "Language",
    "Importa hasta 200 entradas por archivo.": "Import up to 200 entries per file.",
    "Importación no disponible.": "Import not available.",
    "Incluye tus datos privados disponibles": "Includes your available private details",
    "Indica ambas coordenadas.": "Enter both coordinates.",
    "Indica con quién se comparte la idea.": "Choose who the idea is shared with.",
    "Indica el código de la aerolínea y el número de vuelo, por ejemplo PR2680.": "Enter the airline code and the flight number, for example PR2680.",
    "Indica el horario de inicio.": "Enter the start time.",
    "Indica el número de vuelo o el localizador privado de la reserva.": "Enter the flight number or the private booking reference.",
    "Comprueba la fecha y la zona de {field}. Usa una zona como Europe/Madrid.": "Check the {field} date and time zone. Use a zone such as Europe/Madrid.",
    "La hora de {field} se repite o no existe en esa fecha y zona.": "The {field} time is repeated or does not exist on that date in that time zone.",
    "La hora de {field} no es inequívoca en la zona del viaje.": "The {field} time is ambiguous in the trip’s time zone.",
    "La llegada es anterior a la salida. Comprueba la fecha y las zonas del billete.": "Arrival is before departure. Check the dates and time zones on the ticket.",
    "Indica la hora de cierre de equipaje o borra su fecha.": "Enter the bag drop closing time or clear its date.",
    "El cierre de equipaje debe ser el día del vuelo o el anterior.": "Bag drop must close on the departure date or the day before.",
    "El equipaje debe cerrar antes de la salida. Si cierra el día anterior, indica la fecha.": "Bag drop must close before departure. If it closes the day before, enter the date.",
    "La hora de cierre se repite o no existe en la zona del viaje. Comprueba el billete.": "The closing time occurs twice or does not exist in the trip time zone. Check your ticket.",
    "salida": "departure",
    "llegada": "arrival",
    "cierre de equipaje": "bag drop closing",
    "Indica el viaje. Consulta list_trips.": "Specify the trip. See list_trips.",
    "Indica hasta 200 tramos por reserva.": "Enter up to 200 legs per booking.",
    "Indica la fecha de inicio del nuevo viaje.": "Enter the start date of the new trip.",
    "Indica la fecha y la hora del tramo.": "Enter the date and time of the leg.",
    "Indica la fuente y un intervalo de 0 a 1440 minutos.": "Enter the source and a range of 0 to 1440 minutes.",
    "Indica la hora de devolución del coche.": "Enter the car drop-off time.",
    "Indica la hora de llegada al puerto.": "Enter the arrival time in port.",
    "Indica la hora de llegada.": "Enter the arrival time.",
    "Indica la versión revisada.": "Specify the reviewed version.",
    "Indica latitud y longitud.": "Enter latitude and longitude.",
    "Indica los identificadores de los viajeros.": "Provide the travellers' IDs.",
    "Indica quién puede ver la nota.": "Choose who can see the note.",
    "Indica si el coste es personal o compartido.": "Specify whether the cost is personal or shared.",
    "Indica si el preparativo está listo.": "Specify whether the checklist item is done.",
    "Indica si quieres activar la dirección.": "Choose whether to turn on the address.",
    "Indica también la hora de fin.": "Enter the end time as well.",
    "Indica tu nombre dentro del viaje en name.": "Provide your name for the trip in name.",
    "Indica un número de plazas positivo.": "Provide a positive number of places.",
    "Indica un requestId estable de hasta 120 caracteres.": "Provide a stable requestId of up to 120 characters.",
    "Indica una dirección de correo válida.": "Enter a valid email address.",
    "Indica una dirección de proveedor válida.": "Enter a valid provider address.",
    "Inicia sesión con KaiCorp Account.": "Sign in with KaiCorp Account.",
    "Inicio": "Start",
    "Instala icalendar en el servidor para importar calendarios.": "Install icalendar on the server to import calendars.",
    "Instala Pillow en el servidor para leer capturas grandes.": "Install Pillow on the server to read large screenshots.",
    "Instala WeasyPrint en el servidor para descargar el PDF.": "Install WeasyPrint on the server to download the PDF.",
    "Instrucciones de devolución": "Drop-off instructions",
    "Instrucciones de recogida": "Pick-up instructions",
    "Introduce el importe con coma o punto decimal y sin separador de miles.": "Enter the amount with a decimal comma or point and no thousands separator.",
    "Introduce este código en el viaje desde el que activaste los avisos de TripPanel. Caduca en 15 minutos.": "Enter this code in the trip where you turned on TripPanel notices. It expires in 15 minutes.",
    "Introduce un enlace completo http o https, sin espacios ni credenciales.": "Enter a full http or https link, with no spaces or credentials.",
    "Indica como mucho un enlace de cada tipo: reserva, check-in, cómo llegar y fuente.": "Give at most one link of each kind: booking, check-in, directions and source.",
    "Introduce un texto de hasta 24.000 caracteres.": "Enter text of up to 24,000 characters.",
    "Invitación no válida.": "Invalid invitation.",
    "Itinerario": "Itinerary",
    "Itinerario de viaje": "Trip itinerary",
    "Itinerario por confirmar": "Itinerary to confirm",
    "itinerario.pdf": "itinerary.pdf",
    "JSON no válido.": "Invalid JSON.",
    "La cabecera CSV supera los 4.096 caracteres.": "The CSV header is longer than 4,096 characters.",
    "La captura debe tener como máximo 24 megapíxeles.": "The screenshot must be 24 megapixels or smaller.",
    "La carpeta ya se está leyendo.": "The folder is already being read.",
    "La clave de la instalación ha cambiado. Desconecta y vuelve a enlazar la carpeta.": "This installation's key has changed. Disconnect the folder and connect it again.",
    "La conexión ha cambiado. Vuelve a abrir la bandeja.": "The connection has changed. Reopen the inbox.",
    "La conexión se ha interrumpido.": "The connection was interrupted.",
    "La copia es posterior a la versión del viaje. Revisa el estado de la idea.": "The copy is newer than the version in the trip. Check the state of the idea.",
    "La credencial carece de permiso para esta herramienta.": "The credential does not have permission for this tool.",
    "La credencial ha caducado o se ha revocado.": "The credential has expired or been revoked.",
    "La credencial ya se ha entregado o ha caducado. Crea otra.": "The credential has already been shown or has expired. Create another one.",
    "La estimación ha cambiado. Abre de nuevo el viaje.": "The estimate has changed. Open the trip again.",
    "La extracción necesita Poppler y Tesseract instalados en el servidor.": "Extraction needs Poppler and Tesseract installed on the server.",
    "La fila tiene un número distinto de columnas.": "The row has a different number of columns.",
    "La hora debe identificar un instante inequívoco en la zona del viaje.": "The time must point to an unambiguous moment in the trip's time zone.",
    "La idea cambió durante la revisión. Compara otra vez los valores.": "The idea changed while you were reviewing it. Compare the values again.",
    "La idea ha cambiado. Lee el plan antes de volver a votar.": "The idea has changed. Read the plan before you vote again.",
    "La idea ha cambiado. Vuelve a abrirla.": "The idea has changed. Open it again.",
    "La idea ya se ha eliminado.": "The idea has already been deleted.",
    "La invitación ya se usó o no está disponible.": "The invitation has already been used or isn't available.",
    "La lectura ha tardado demasiado. Prueba con una sola página.": "Reading took too long. Try a single page.",
    "La moneda seleccionada admite {digits} decimales.": "The selected currency allows {digits} decimal places.",
    "La nota ha cambiado. Revisa el texto actual antes de guardar.": "The note has changed. Check the current text before saving.",
    "La nota se ha eliminado.": "The note has been deleted.",
    "La reserva ha cambiado. Revisa el horario vigente.": "The booking has changed. Check the current schedule.",
    "La reserva ha cambiado. Revisa el horario y crea una propuesta nueva.": "The booking has changed. Check the schedule and create a new proposal.",
    "La respuesta de identidad no corresponde a este acceso.": "The identity response does not match this sign-in.",
    "La respuesta del proveedor no identifica el correo solicitado.": "The provider's response does not identify the requested email.",
    "La salida del alojamiento debe ser posterior a la entrada.": "Check-out must be after check-in.",
    "La salida ya está guardada como reserva. Revisa sus fechas en el viaje.": "The check-out is already saved as a booking. Check its dates in the trip.",
    "La siguiente etapa del crucero sale antes de llegar a puerto.": "The next cruise segment departs before arrival in port.",
    "La solicitud ya corresponde a otra plantilla.": "This request already belongs to another template.",
    "La solicitud ya guardó otra reserva.": "This request already saved a different booking.",
    "La zona horaria solo se puede cambiar antes de añadir reservas, ideas o importaciones: cambiarla movería sus horas.": "The time zone can only be changed before adding bookings, ideas or imports: changing it would shift their times.",
    "Las claves del dispositivo no son válidas.": "The device keys are not valid.",
    "Las fechas del plan quedan fuera del calendario.": "The plan dates fall outside the calendar.",
    "Las plazas reservadas deben ser un número entero positivo.": "Places booked must be a positive whole number.",
    "Las reglas de reprogramación se aplican a vuelos.": "Reschedule rules apply to flights.",
    "Las visitas intermedias deben ser ideas distintas del inicio y del destino.": "Visits in between must be ideas other than the start and the destination.",
    "Llegada": "Arrival",
    "Localizador": "Booking reference",
    "Localizador común": "Shared booking reference",
    "Los permisos solicitados exceden los de tu cuenta.": "The requested permissions exceed those of your account.",
    "Lote no disponible.": "Batch not available.",
    "Mapa de las paradas numeradas": "Map of the numbered stops",
    "Mapa del viaje": "Trip map",
    "Marca lo que hayas preparado. Antes de cerrar esta copia, guarda los cambios e impórtalos en Viaje → Preparativos cuando vuelvas a tener conexión.": "Tick off what you have prepared. Before closing this copy, save the changes and import them in Trip → Checklist once you are back online.",
    "Margen estimado de {low} a {high} min": "Estimated buffer of {low} to {high} min",
    "Margen estimado de {minutes} min": "Estimated buffer of {minutes} min",
    "Llegas {minutes} min después del cierre de equipaje. Revisa tus alternativas.": "You arrive {minutes} min after bag drop closes. Check your alternatives.",
    "Llegas {minutes} min después de la salida. Revisa tus alternativas.": "You arrive {minutes} min after departure. Check your alternatives.",
    "Sin margen para el traslado. Revisa tus alternativas.": "No time for the transfer. Check your alternatives.",
    "Ni el traslado más rápido de la estimación llega a tiempo. Revisa tus alternativas.": "Even the shortest estimated transfer is too late. Check your alternatives.",
    "El traslado podría dejarte sin margen. Comprueba la ruta.": "The transfer could leave you with no time to spare. Check the route.",
    "Mis conexiones": "My connections",
    "Muelle de llegada": "Arrival pier",
    "Muelle de salida": "Departure pier",
    "Necesitas acceso a la reserva.": "You need access to the booking.",
    "Necesitas permiso de aportación.": "You need Contribute permission.",
    "Necesitas permiso de revisión para quitar el tramo.": "You need Review permission to remove the leg.",
    "Necesitas permiso de revisión sobre esta reserva.": "You need Review permission for this booking.",
    "No hay ideas en esta selección.": "There are no ideas in this selection.",
    "No hay paradas con coordenadas disponibles.": "No stops with coordinates available.",
    "No hay reservas para esta selección.": "No bookings for this selection.",
    "No se ha podido comprobar la firma. Inténtalo más tarde.": "The signature could not be checked. Try again later.",
    "No se han podido leer los datos del pase guardado.": "The data in the saved pass could not be read.",
    "No se pudo completar la conexión IMAP segura.": "The secure IMAP connection could not be completed.",
    "No se pudo completar la operación.": "The operation could not be completed.",
    "No se pudo comprobar el tamaño de la captura.": "The screenshot size could not be checked.",
    "No se pudo confirmar la identidad con Account.": "The identity could not be confirmed with Account.",
    "No se pudo generar el PDF. Puedes descargar la copia HTML.": "The PDF could not be generated. You can download the HTML copy.",
    "No se pudo leer el archivo.": "The file could not be read.",
    "No se pudo leer el CSV. Revisa las comillas y el separador.": "The CSV could not be read. Check the quotes and the separator.",
    "No se pudo leer el documento. Comprueba que se abre y que no está protegido con contraseña.": "The document could not be read. Check that it opens and isn't password-protected.",
    "No se pudo leer el formato MIME del correo.": "The email's MIME format could not be read.",
    "No se pudo leer el tamaño del JPEG.": "The JPEG size could not be read.",
    "No se pudo leer la captura.": "The screenshot could not be read.",
    "No se pudo localizar el último correo de la carpeta.": "The latest email in the folder could not be found.",
    "Nota no disponible.": "Note not available.",
    "Nota privada": "Private note",
    "Notas del viaje": "Trip notes",
    "Nueva idea personal": "New personal idea",
    "Número de tren: {number}": "Train number: {number}",
    "Oferta de cambio": "Change offer",
    "Oficina de devolución: {place}": "Drop-off location: {place}",
    "Oficina de recogida: {place}": "Pick-up location: {place}",
    "Operación de avisos desconocida.": "Unknown notices operation.",
    "Ordena los tramos por fecha de inicio.": "Sort the legs by start date.",
    "Ordenar paradas": "Order stops",
    "Origen no permitido.": "Origin not allowed.",
    "Origen: {place}": "From: {place}",
    "Otra persona ha editado la parada. Vuelve a abrir el mapa.": "Someone else has edited the stop. Open the map again.",
    "Otra persona ya ha confirmado esta reserva.": "Someone else has already confirmed this booking.",
    "Para asignarlo a otra persona debes compartirlo.": "To assign it to someone else, you need to share it.",
    "Para {name}": "For {name}",
    "Parada no disponible.": "Stop not available.",
    "Parada no válida para esta reserva.": "Invalid stop for this booking.",
    "Pase no disponible.": "Pass not available.",
    "Paso no válido.": "Invalid step.",
    "Pega el enlace original de Google Wallet de pay.google.com.": "Paste the original Google Wallet link from pay.google.com.",
    "Pega el texto de la reserva o su enlace.": "Paste the booking text or its link.",
    "Personal": "Personal",
    "Personales": "Personal",
    "Petición vacía o demasiado grande.": "The request is empty or too large.",
    "Plantilla no disponible.": "Template not available.",
    "Plazas reservadas": "Places booked",
    "Preparar cambio de horario": "Prepare schedule change",
    "Preparativo no disponible.": "Checklist item not available.",
    "Preparativos": "Checklist",
    "Primero verifica tu dirección.": "Verify your address first.",
    "Esta reserva no admite esos cambios.": "Those changes are not available for this booking.",
    "Ya hay una reserva con el mismo localizador, fecha, trayecto y viajeros.": "A booking already has this reference, date, route and travellers.",
    "Modifica al menos un dato de la reserva.": "Change at least one booking detail.",
    "La reserva ha cambiado. Revisa los datos actuales antes de continuar.": "The booking has changed. Review the current details before continuing.",
    "Confirma qué reserva quieres cancelar solo en TripPanel.": "Confirm which booking you want to cancel in TripPanel only.",
    "Una reserva se ha marcado como cancelada solo en TripPanel. Consulta Cambios para ver los detalles.": "A booking has been marked as cancelled in TripPanel only. See Changes for details.",
    "Propuesta no disponible.": "Proposal not available.",
    "Puerto de llegada: {port}": "Arrival port: {port}",
    "Puerto de salida: {port}": "Departure port: {port}",
    "Página de notas no válida.": "Invalid notes page.",
    "Página no disponible.": "Page not available.",
    "Página no válida.": "Invalid page.",
    "Recogida": "Pick-up",
    "Recogida {time}": "Pick-up {time}",
    "Recordatorio de TripPanel": "TripPanel reminder",
    "Reprogramación aprobada": "Reschedule approved",
    "Reserva no disponible para este perfil.": "Booking not available for this profile.",
    "Reserva no disponible.": "Booking not available.",
    "Reservas iniciales": "Initial bookings",
    "Respuesta de acceso no válida.": "Invalid sign-in response.",
    "restaurante": "restaurant",
    "Restaurante": "Restaurant",
    "Revisa el cierre de equipaje para la nueva salida.": "Check when bag drop closes for the new departure.",
    "Revisa la carpeta, el usuario y la contraseña de aplicación.": "Check the folder, username and app password.",
    "Revisa la fecha y la hora. Deben identificar un instante inequívoco en la zona del viaje.": "Check the date and time. They must point to an unambiguous moment in the trip's time zone.",
    "Rol no válido.": "Invalid role.",
    "Ruta de acceso desconocida.": "Unknown sign-in route.",
    "Ruta desconocida.": "Unknown route.",
    "Salida": "Departure",
    "Salida del alojamiento el {date}": "Check-out on {date}",
    "Salida del alojamiento {date}": "Check-out {date}",
    "Se admiten hasta diez billetes por correo.": "Up to ten tickets per email are allowed.",
    "Se ha confirmado un cambio en tu reserva de {type}. Abre Cambios en TripPanel para consultar el horario vigente.": "A change to your {type} booking has been confirmed. Open Changes in TripPanel to check the current schedule.",
    "Se necesita un mensaje de correo en formato EML.": "An email in EML format is needed.",
    "Se requiere JSON.": "JSON is required.",
    "Se requiere un aviso de Account.": "An Account notice is required.",
    "Se requiere un objeto JSON.": "A JSON object is required.",
    "Se requiere una credencial de asistente vigente.": "A valid assistant credential is required.",
    "Selecciona de 1 a 200 preparativos para la plantilla.": "Select 1 to 200 checklist items for the template.",
    "Selecciona el mismo archivo que figura en el lote.": "Select the same file that is listed in the batch.",
    "Selecciona entre uno y 50 archivos.": "Select between 1 and 50 files.",
    "Selecciona las ideas que quieres incluir.": "Select the ideas you want to include.",
    "Selecciona las notas que quieres incluir.": "Select the notes you want to include.",
    "Selecciona los costes que quieres incluir.": "Select the costs you want to include.",
    "Selecciona los viajeros de la reserva.": "Select the travellers on the booking.",
    "Selecciona Me apunto, Paso o Sin votar.": "Select “I'm in”, “I'll pass” or “No vote”.",
    "Selecciona qué partes del viaje quieres copiar.": "Select which parts of the trip you want to copy.",
    "Selecciona un archivo con un calendario VCALENDAR.": "Select a file with a VCALENDAR calendar.",
    "Selecciona un archivo CSV o ICS en UTF-8.": "Select a CSV or ICS file in UTF-8.",
    "Selecciona un cambio de idea de este viaje y perfil.": "Select an idea change from this trip and profile.",
    "Selecciona un correo EML de hasta 4 MiB.": "Select an EML email of up to 4 MiB.",
    "Selecciona un horario de este viaje y perfil.": "Select a schedule from this trip and profile.",
    "Selecciona un pase .pkpass de hasta 4 MiB.": "Select a .pkpass pass of up to 4 MiB.",
    "Selecciona un PDF de hasta 4 MiB.": "Select a PDF of up to 4 MiB.",
    "Selecciona un PDF, PNG o JPEG de hasta 4 MiB.": "Select a PDF, PNG or JPEG of up to 4 MiB.",
    "Selecciona un PDF, PNG o JPEG.": "Select a PDF, PNG or JPEG.",
    "Selecciona una moneda del catálogo.": "Select a currency from the catalogue.",
    "Selecciona una parada del viaje.": "Select a stop in the trip.",
    "Selecciona una persona de este viaje.": "Select a person from this trip.",
    "Selección de guía no válida.": "Invalid guide selection.",
    "Selección de horarios no válida.": "Invalid schedule selection.",
    "Selección de itinerario no válida.": "Invalid itinerary selection.",
    "Serie recurrente. Exporta la cita individual.": "Recurring series. Export the individual appointment.",
    "Sin asignar": "Unassigned",
    "Solo cabe un enlace a tu correo o a tu cuenta por reserva.": "A booking can hold only one link to your email or account.",
    "Solo quien creó el viaje puede borrarlo.": "Only the person who created the trip can delete it.",
    "Solo quien creó el viaje puede cambiar sus datos.": "Only the person who created the trip can change its details.",
    "Solo quien creó el viaje puede gestionar el acceso.": "Only the person who created the trip can manage access.",
    "Solo se pueden revisar eventos publicados o invitaciones.": "Only published events or invitations can be reviewed.",
    "Solo tú": "Only you",
    "Tareas": "Tasks",
    "Terminal de llegada": "Arrival terminal",
    "Terminal de salida": "Departure terminal",
    "Texto de {title}": "Text of {title}",
    "Tipo de reserva desconocido.": "Unknown booking type.",
    "Todo el grupo": "Whole group",
    "Todos los días": "All days",
    "Total por moneda": "Total by currency",
    "Tramo previsto no disponible.": "Planned leg not available.",
    "Tramo {n} de {total}": "Leg {n} of {total}",
    "traslado": "transfer",
    "Traslado": "Transfer",
    "tren": "train",
    "Tren": "Train",
    "TripPanel · Agenda de viaje": "TripPanel · Trip schedule",
    "TripPanel, inicio": "TripPanel, home",
    "Tu cartera ha cambiado. Vuelve a abrirla antes de guardar.": "Your wallet has changed. Open it again before saving.",
    "Tu papel en este viaje no permite esta herramienta.": "Your role in this trip does not allow this tool.",
    "Tu voto ha cambiado en otra sesión. Revisa la selección actual.": "Your vote has changed in another session. Check the current selection.",
    "Ubica ambas paradas en el mapa del viaje.": "Place both stops on the trip map.",
    "Una parada ha cambiado. Actualiza el viaje antes de calcular la ruta.": "A stop has changed. Refresh the trip before calculating the route.",
    "Usa el origen configurado para TripPanel.": "Use the origin configured for TripPanel.",
    "Usa la dirección local de TripPanel.": "Use TripPanel's local address.",
    "Usa una hora válida en formato HH:MM.": "Use a valid time in HH:MM format.",
    "Ver billete compartido": "View shared ticket",
    "Verifica tu correo en TripPanel": "Verify your email in TripPanel",
    "Versión de protocolo no admitida.": "Unsupported protocol version.",
    "Viaje ficticio de Filipinas": "Example trip to the Philippines",
    "Viaje no disponible.": "Trip not available.",
    "viaje-sin-conexion.zip": "offline-trip.zip",
    "viaje.html": "trip.html",
    "viaje.zip": "trip.zip",
    "Viajeros": "Travellers",
    "Visados y derechos en Filipinas": "Visas and passenger rights in the Philippines",
    "Volver a TripPanel": "Back to TripPanel",
    "vuelo": "flight",
    "Vuelo": "Flight",
    "Vuelo no disponible en tu historial.": "Flight not available in your history.",
    "Vuelo: {number}": "Flight: {number}",
    "Vuelve a abrir los avisos para renovar la clave del dispositivo.": "Open the notices again to renew the device key.",
    "Vuelve a entrar en TripPanel para leer la carpeta.": "Sign in to TripPanel again to read the folder.",
    "Ya formas parte del viaje con esta sesión.": "You're already part of the trip in this session.",
    "Ya hay una carpeta conectada a este viaje y perfil.": "A folder is already connected to this trip and profile.",
    "{label} a las {clock} del {day} ({zone}).": "{label} at {clock} on {day} ({zone}).",
    "{minutes} min de margen bruto": "{minutes} min gross buffer",
}
PAGE_TEXTS = ("TripPanel · Agenda de viaje", "TripPanel, inicio", "Cargando el viaje…", "Hecho por", "Idioma")


def pick(value):
    """Idioma válido a partir de un valor cualquiera (cookie, parámetro)."""
    return value if value in LANGS else DEFAULT


def requested(query):
    """Idioma pedido con ?lang= en la dirección, o None si no se pide uno válido."""
    try:
        values = parse_qs(query, max_num_fields=32).get("lang", [])
    except ValueError:
        return None
    return values[0] if len(values) == 1 and values[0] in LANGS else None


def cookie(lang, secure):
    return (
        f"{COOKIE}={pick(lang)}; Path=/; HttpOnly; SameSite=Lax; Max-Age={COOKIE_TTL}"
        + ("; Secure" if secure else "")
    )


def tr(lang, text):
    return EN.get(text, text) if lang == "en" else text


# Idioma de lo que se genera ahora: la petición en curso (server.py) o el aviso que se
# envía (notifications.py). Así las páginas, el PDF y los correos no pasan el idioma de
# función en función.
CURRENT = ContextVar("tp_lang", default=DEFAULT)


def current():
    return CURRENT.get()


@contextmanager
def using(lang):
    token = CURRENT.set(pick(lang))
    try:
        yield
    finally:
        CURRENT.reset(token)


def t(text):
    """Texto de una página, archivo o aviso que se genera ahora, en el idioma en curso.
    Con {variables}, la plantilla traducida; se rellena después con .format()."""
    return tr(CURRENT.get(), text)


def shown(value):
    """Texto marcado con mark() en otra parte (una etiqueta de un diccionario, por
    ejemplo), en el idioma en curso. Para literales, t()."""
    return tr(CURRENT.get(), value)


def variants(value):
    """Texto marcado con mark() en cada idioma, sin repetir: para reconocer lo que
    TripPanel generó en cualquiera de ellos (p. ej. un calendario que se reimporta)."""
    return tuple(dict.fromkeys(tr(lang, value) for lang in LANGS))


WEB = Path(__file__).resolve().parent / "web"
WEB_KEY = re.compile(r'\btr\(\s*"((?:[^"\\\n]|\\.)*)"')
WEB_PLURAL = re.compile(r'\btrn\([^,()]+,\s*"((?:[^"\\\n]|\\.)*)"\s*,\s*"((?:[^"\\\n]|\\.)*)"')


@lru_cache(maxsize=1)
def web_words():
    text = (WEB / "i18n-en.js").read_text(encoding="utf-8")
    return json.loads(re.search(r"const TripPanelEnglish = (\{.*?\n\});", text, re.S).group(1))


@lru_cache(maxsize=64)
def page_scripts(names):
    """Para una página autónoma en inglés: el diccionario que usan sus scripts y i18n.js.

    Solo lleva las entradas de tr("…") y trn(…) de esos archivos de web/, no el
    diccionario entero. Va antes que esos scripts; la página declara <html lang="en">.
    """
    keys = set()
    for name in names:
        source = (WEB / name).read_text(encoding="utf-8")
        for raw in WEB_KEY.findall(source):
            keys.add(json.loads('"' + raw.replace("\\'", "'") + '"'))
        for pair in WEB_PLURAL.findall(source):
            keys.update(json.loads('"' + raw.replace("\\'", "'") + '"') for raw in pair)
    words = web_words()
    subset = {key: words[key] for key in sorted(keys) if key in words}
    payload = json.dumps(subset, ensure_ascii=False).replace("<", "\\u003c")
    runtime = (WEB / "i18n.js").read_text(encoding="utf-8")
    return f"<script>const TripPanelEnglish = {payload};</script><script>{runtime}</script>"


def mark(text):
    """Señala un texto que el servidor genera o guarda en español y que se traduce al
    mostrarlo, con text() o label(). No lo cambia: sirve para la prueba de cobertura."""
    return text


MARK = re.compile(r"\{(\w+)\}")
# Campos de las respuestas con textos del servidor ya rellenos (recibos de importación,
# márgenes de conexión). Todo lo demás de esas respuestas es contenido de la persona.
SERVER_FIELDS = ("error", "bagDropReview", "margin", "impact")


@lru_cache(maxsize=1024)
def _pattern(template):
    """Expresión que reconoce una plantilla ya rellena, y la longitud de su texto fijo."""
    parts, seen = MARK.split(template), set()
    regex = []
    for index, part in enumerate(parts):
        if index % 2 == 0:
            regex.append(re.escape(part))
        else:
            regex.append(f"(?P={part})" if part in seen else f"(?P<{part}>.+?)")
            seen.add(part)
    return re.compile("".join(regex), re.S), sum(len(p) for p in parts[::2])


def text(lang, value):
    """Texto en español que el servidor rellenó antes (guardado o recién generado).

    Se busca tal cual en el diccionario y, si no está, como plantilla rellena: gana la
    plantilla con más texto fijo, y sus valores se traducen si tienen traducción.
    """
    if lang != "en" or not isinstance(value, str) or not value:
        return value
    if value in EN:
        return EN[value]
    best = None
    for key in EN:
        if "{" not in key:
            continue
        pattern, fixed = _pattern(key)
        match = pattern.fullmatch(value)
        if match and (best is None or fixed > best[0]):
            best = (fixed, key, match)
    if best is None:
        return value
    _, key, match = best
    return EN[key].format(**{name: EN.get(found, found) for name, found in match.groupdict().items()})


def label(lang, value):
    """Etiqueta de una entrada importada: «Fila 3 · Hotel · 2027-02-06». Solo la primera
    parte la pone el servidor; el resto es de la reserva y no se toca."""
    if lang != "en" or not isinstance(value, str):
        return value
    head, sep, rest = value.partition(" · ")
    return text(lang, head) + sep + rest


def server_texts(lang, value):
    """Copia de una respuesta con sus etiquetas y avisos del servidor en el idioma pedido.

    Solo para respuestas de importación y de conexiones, donde `label` y los campos de
    SERVER_FIELDS los escribe el servidor. En español devuelve el mismo objeto.
    """
    if lang != "en":
        return value
    if isinstance(value, list):
        return [server_texts(lang, item) for item in value]
    if not isinstance(value, dict):
        return value
    result = {}
    for key, item in value.items():
        if key == "label" and isinstance(item, str):
            result[key] = label(lang, item)
        elif key in SERVER_FIELDS and isinstance(item, str):
            result[key] = text(lang, item)
        else:
            result[key] = server_texts(lang, item)
    return result


def problem(lang, exc):
    """Mensaje de un store.Problem en el idioma pedido.

    Con {variables}, se traduce la plantilla y también cada valor de texto que
    tenga traducción. Si la plantilla no está traducida, queda todo en español.
    """
    values = getattr(exc, "values", None)
    if lang != "en" or not values:
        return tr(lang, str(exc))
    if exc.template not in EN:
        return str(exc)
    return EN[exc.template].format(
        **{key: tr(lang, value) if isinstance(value, str) else value for key, value in values.items()}
    )


def index(page, lang):
    """Portada de la app en el idioma pedido: <html lang> y, en inglés, su diccionario."""
    if lang != "en":
        return page
    if page.count(PAGE_LANG) != 1 or page.count(PAGE_SCRIPT) != 1:
        raise ValueError("index.html debe declarar lang=\"es\" y cargar /i18n.js una sola vez.")
    if any(page.count(text) != 1 for text in PAGE_TEXTS):
        raise ValueError("index.html debe contener una vez cada texto de i18n.PAGE_TEXTS.")
    for text in PAGE_TEXTS:
        page = page.replace(text, EN[text])
    return page.replace(PAGE_LANG, '<html lang="en">').replace(
        PAGE_SCRIPT, '<script src="/i18n-en.js" defer></script>\n    ' + PAGE_SCRIPT
    )

