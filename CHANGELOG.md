# Cambios

Qué trae cada versión publicada de TripPanel, con la más reciente arriba. La versión
en curso está en [`VERSION`](VERSION): el tag `vX.Y.Z` que publica una release debe
nombrarla, y su entrada va aquí.

## 0.19.1 — 2027-01-01

- El control de publicación exige que la imagen de retorno conserve la comprobación de sesiones de Account (0.19.0 o posterior).
- Se prueba la reconexión tras el reinicio de Account con un dispositivo revocado y otro vigente.

## 0.19.0 — 2026-12-30

- Comprueba con Account la sesión de cada solicitud privada cuando el canal local está configurado. Las sesiones vigentes que ya incluyen el identificador de sesión siguen funcionando.
- Si la comprobación se interrumpe, vuelve a intentarlo cuando esté disponible. El acceso a viajes y documentos sigue respetando los permisos de cada viaje.

## 0.18.1 — 2026-12-27

- La cabecera y la demo comparten el selector de aplicaciones. El menú conserva el idioma y el tema y se puede recorrer con el teclado sin interferir con los formularios del viaje.

## 0.18.0 — 2026-12-26

- Envía a TabUp un coste compartido que hayas creado. Elige grupo, pagador y participantes, y comprueba la conversión, el reparto y tu saldo antes de confirmar.
- Las dos aplicaciones comprueban la identidad de KaiCorp Account. Las notas, los billetes y los datos de la reserva se quedan en TripPanel.
- Recupera el borrador al volver a conectarte. Si se interrumpe la confirmación, consulta el recibo antes de volver a enviar el gasto.
- Abre el gasto en TabUp desde el viaje y comprueba si se ha modificado. La integración se activa al configurar ambos servicios.
- Al volver a bloquear la copia sin conexión, TripPanel comprueba de nuevo a qué cuenta pertenece antes de ofrecerla en el dispositivo.

## 0.17.0 — 2026-12-26

- Al añadir una ubicación, TripPanel distingue los aeropuertos de una misma ciudad. Si otra persona mueve la parada mientras la editas, puedes comparar las dos posiciones antes de guardar.
- Guarda una copia cifrada de tu agenda, el mapa de referencia y los billetes que elijas. Puedes abrirla desde el icono de TripPanel sin conexión, ampliar el PDF o consultar su texto.
- Anota cambios de hora sin cobertura. Al volver a conectarte, compara el horario original, el vigente y tu borrador antes de enviar una propuesta.
- Las actualizaciones interrumpidas conservan la última copia completa. Al reconectar se comprueban los permisos y la vigencia de los billetes. Cerrar sesión elimina las copias y los borradores de este navegador.
- Si cambia el foco de la pestaña durante la reconexión, la vista refleja los permisos que ya se guardaron en el dispositivo.
- Los avisos de actualización también tienen en cuenta los puntos del mapa. Puede aparecer un aviso al consultar una descarga de la versión anterior. Los ficheros ya descargados se conservan.

## 0.16.0 — 2026-12-25

- La bandeja privada permite buscar por vuelo, trayecto y asunto, filtrar por estado y contrastar el número de viajeros de dos correos.
- Recibir varias veces el mismo correo conserva una copia por viajero. Los avisos equivalentes de una reserva pueden compartir una decisión sin compartir el original.
- Mis avisos muestra los cambios confirmados que te afectan y las propuestas que siguen pendientes. Se revisa la vigencia de cada aviso antes de enviarlo.
- Los permisos de un asistente se pueden reducir por viaje. Al revocar una conexión, TripPanel indica si Account confirmó el cierre de la sesión delegada.
- Se añade una tabla para registrar el canal de entrada y las repeticiones. Se conservan los datos existentes y los permisos de acceso.

## 0.15.0 — 2026-12-25

- Hoy reúne la próxima salida, los plazos y el margen de las conexiones. Viaje permite recorrer la agenda y el mapa por días, incluso cuando un trayecto cruza la medianoche o cambia de zona horaria.
- Cambios muestra el efecto de cada propuesta antes de confirmarla. Se puede deshacer una decisión o reabrir una propuesta sin borrar el historial.
- Mis billetes reúne los documentos a los que tiene acceso cada viajero y distingue los de una reserva anterior. La anotación «Reservado por» se guarda de forma privada.
- La actualización conserva las tablas existentes y añade una tabla vacía para las anotaciones. Amplía las pruebas de permisos, calendarios y navegación entre dispositivos en los cuatro idiomas.

## 0.14.0 — 2026-12-24

- Quien organiza el viaje puede ver quién ha entrado, cancelar invitaciones y retirar o devolver el acceso a la misma cuenta sin perder reservas ni historial.
- Quien sube un billete puede cambiar con quién lo comparte sin volver a cargar el archivo. El horario público y el calendario conservan sus propios permisos.
- Al retirar a una persona se cierran sus accesos a ese viaje y se revocan las credenciales específicas. Devolverle el acceso no reactiva esas credenciales.
- Añade pruebas de permisos y de conexión con Account, incluida la carga lenta de la sesión al configurar asistentes. Actualiza las dependencias de Go.

## 0.13.5 — 2026-12-23

- Sincroniza la cabecera común 0.2.2 y conserva las acciones propias de TripPanel.
- Comprueba el recorrido de alta desde la ficha de la aplicación y la demo en cuatro idiomas. Aclara la diferencia entre revocar una credencial de asistente y retirar la autorización completa en Account.

## 0.13.4 — 2026-12-21

- Añade Games al selector de aplicaciones en los cuatro idiomas.

## 0.13.3 — 2026-12-21

- Añade OneLeft al selector de aplicaciones en los cuatro idiomas.

## 0.13.2 — 2026-12-16

- Abrir el panel de StatusDrop desde el selector. Mantener el estado del
  sistema en el tablero público con o sin sesión en los cuatro idiomas.
- Fijar la compilación de la imagen en Go 1.27.5 para ambas arquitecturas.

## 0.13.1 — 2026-12-15

- Conservar el idioma y el tema al pasar de la portada o la demo a KaiCorp
  Account. Leer la preferencia compartida en el servidor al volver a
  TripPanel.

## 0.13.0 — 2026-12-15

- La portada, la demo y el panel de viaje están disponibles en español, inglés, francés y alemán, con temas claro y oscuro.
- La navegación agrupa costes, notas y grupo en **Más**. En una reserva se ven primero los horarios, los billetes y el margen de conexión. Se puede volver al borrador desde la importación.
- El mapa permite buscar ciudades, puertos y aeropuertos, marcar un punto y arrastrarlo. La edición de coordenadas sigue disponible. El catálogo local sugiere ubicaciones aproximadas cuando la coincidencia es inequívoca y respeta los puntos guardados o retirados.
- Se mantiene el formato de los datos de viaje y se amplía la cobertura de pruebas de navegación, ubicación y privacidad.

## 0.12.1 — 2026-12-14

- Integra la cabecera de KaiCorp en Horizonte con navegación en español,
  inglés, francés y alemán. Conserva el día y la vista al cambiar de idioma.
  El viaje sigue disponible en español e inglés.

## 0.12.0 — 2026-12-14

- **Asistentes** guía la conexión de ChatGPT, Codex, Claude Code y otros clientes MCP compatibles. Cada persona puede registrar su propio asistente con una dirección de retorno exacta.
- El consentimiento permite elegir un viaje y los permisos durante una hora. **Comprobar conexión** distingue la autorización del primer uso correcto. Es posible revocar una conexión o eliminar el registro y todos sus accesos.
- Se mejora el descubrimiento de OAuth y la recuperación cuando la cuenta o la dirección de retorno no coinciden.
- Para habilitar la guía, configura `TRIPPANEL_MCP_SELF_SERVICE=1`. Se conservan los clientes del operador y las claves manuales. [Configuración y límites](docs/oauth-mcp.md) · [Pruebas de la guía](docs/revision-oauth-personal.md)

## 0.11.0 — 2026-12-14

[Objetivo y validación de la candidata Horizonte](docs/aceptacion-v0.11.0.md)

- Mis viajes identifica cada viaje con una ilustración generada en el dispositivo. Las guías específicas quedan agrupadas por destino.
- Hoy destaca el próximo hito, el billete y el margen de conexión. Cambios explica el efecto de aprobar una propuesta.
- Viaje reúne agenda y mapa. El filtro de día funciona en ambas vistas y puedes localizar una parada o volver a su reserva con el teclado.
- React y TypeScript sustituyen los scripts anteriores de la web, el consentimiento, la guía y la copia sin conexión. Vite compila también el worker de avisos.
- Un único servidor Go gestiona la web, la API, SQLite, las reservas, los documentos, OAuth, MCP y las entregas de correo y avisos. Las copias y la entrada de correo usan `trippanel backup`, `trippanel restore` y `trippanel inbound`.
- El despliegue reutiliza el volumen SQLite de v0.10.0. El ensayo con la imagen anterior incluye el retorno sobre la misma base y la restauración en otro archivo.

## 0.10.0 — 2026-12-13

[Objetivo y validación de la candidata](docs/aceptacion-v0.10.0.md)

- **Asistentes** se abre desde el menú principal y desde cada viaje. OAuth permite elegir un viaje y reducir los permisos que solicita el asistente. Se puede comprobar el acceso efectivo y revocarlo. La clave manual pasa a las opciones avanzadas.
- El servidor MCP admite clientes públicos con identificador conocido y registro asistido para direcciones de retorno aprobadas. En esta versión se comprobaron las generaciones 1.x y 2.x del SDK utilizado entonces.
- Se pueden ver y revocar las claves de cuenta desde cada viaje. El diálogo indica si la revocación afecta a todos los viajes y avisa cuando no puede actualizar la lista.
- **Hoy** prioriza los billetes vigentes y distingue los privados de los compartidos aunque tengan el mismo nombre. La última copia local indica la fecha de generación y los billetes seleccionados. Si cambian los datos del viaje, ofrece actualizar la copia.
- **Cambios** reúne correos pendientes y discrepancias. Muestra el margen tras un cambio de horario. Un revisor puede cerrar una discrepancia o rechazar una propuesta sin cambiar la reserva. Se pueden comparar dos recuentos de viajeros en la bandeja personal sin compartir los correos.
- La detección de duplicados comprueba todos los tramos antes de guardar. El directorio abre más rápido en viajes grandes. La primera reserva, la selección de zona horaria y los permisos del grupo son más fáciles de encontrar.

## 0.9.1 — 2026-12-13

- Al guardar una copia del viaje, las instrucciones indican el nombre de la agenda que contiene el ZIP. En inglés es `trip.html` y en español sigue siendo `viaje.html`.

## 0.9.0 — 2026-12-13

[Alcance y comprobaciones](docs/aceptacion-v0.9.0.md)

- Hoy permite abrir el próximo billete o elegir otro en Modo aeropuerto. La copia personal destaca el siguiente hito y muestra qué archivos se guardaron.
- Una estancia puede tener la hora pendiente. Los vuelos admiten un cierre de equipaje la víspera y el detalle de conexión diferencia retrasos y riesgos.
- Las correcciones y cancelaciones se revisan en Cambios. Se conservan las versiones y las discrepancias de las fuentes. Las decisiones solo afectan a TripPanel.
- Cada viajero puede recibir documentos individuales o compartidos. La web y MCP permiten incorporar y sustituir PDF, PNG y JPEG.
- Las instalaciones con clientes OAuth registrados pueden conectar un asistente durante una hora a un solo viaje. Las claves manuales siguen disponibles.
- Se actualizan las herramientas de pruebas y la referencia de retorno a v0.8.0.

## 0.8.0 — 2026-12-11

- Hoy muestra el itinerario local, separa los hitos del viaje y da acceso directo al billete.
- El alta conserva valores al cambiar de tipo o volver a un borrador. La importación reúne archivos y texto, y el alta puede convertir las horas locales del billete.
- Agenda acerca la búsqueda de reservas, el mapa, las notas del día y los preparativos. Cambios da prioridad a lo que queda por revisar.
- Compartir explica quién puede consultar el viaje. El ZIP de agenda y billetes y el itinerario en PDF tienen opciones de privacidad propias.
- Las mejoras de foco, navegación y tamaño de texto se comprobaron en español e inglés. La imagen de retorno es la de v0.7.0.

## 0.7.0 — 2026-12-10

- Una reserva puede llevar enlaces con etiqueta: el de la reserva, el de check-in y
  el de cómo llegar. En una reserva con varios tramos, cada tramo lleva los suyos.
  Los ven quien la aporta y sus viajeros. (#34)
- Un enlace a un buzón o a una cuenta personal se guarda como fuente original y solo
  lo ve quien lo aporta. (#34)
- Ningún enlace sale en el enlace de lectura, en el calendario ni en las lecturas del
  MCP. `add_booking` acepta `links`. (#34)
- No hay tablas, columnas ni variables de entorno nuevas. La vuelta atrás declarada
  es la v0.6.2. (#35)

## 0.6.2 — 2026-12-09

- El selector de KaiCorp Labs y el pie común salen cuando TripPanel usa KaiCorp
  Account, sin configuración aparte. (#32)
- `add_booking` acepta el enlace privado de la reserva. (#31)

## 0.6.1 — 2026-12-09

- Selector de KaiCorp Labs y pie común de la casa. La v0.6.2 cambió cómo se activan.
  (#29)

## 0.6.0 — 2026-12-08

- La interfaz está también en inglés: las pantallas, las herramientas, los mensajes
  del servidor y lo que sale de la aplicación. Se elige con un selector de idioma.
  (#19, #22, #23, #24, #25, #26)

## 0.5.0 — 2026-12-06

- El rediseño Horario, completo: la agenda del grupo pone a cada persona en una
  columna (#14), en el móvil las vistas bajan al pie (#16), y la copia, la demo, el
  PDF y la guía usan sus colores (#17).

## 0.4.0 — 2026-12-05

- Un asistente puede trabajar con todos los viajes de la cuenta: las credenciales se
  acreditan con KaiCorp Account (#10) y el MCP llega a todos los viajes (#11).
- Un viaje se edita y se borra desde sus ajustes. (#8)
- Primeras pantallas con la piel Horario: sus tipografías (#9), Hoy como línea de
  tiempo con el margen entre tramos (#12) y cada cambio como tabla con a quién afecta
  y el margen que deja (#13).

## 0.3.0 — 2026-12-04

- Correo por MCP, calendario y acceso sin conexión. (#6)
- Reimportar el calendario conserva estancias, trenes y traslados. (#5)

## 0.2.1 — 2026-12-04

- Corrige las indicaciones de alquiler y protege el localizador al volver a la
  v0.2.0. (#3)

## 0.2.0 — 2026-12-03

- Candidata verificada contra la v0.1.0. (#2)

## 0.1.0 — 2026-12-03

- Primera versión publicada.
