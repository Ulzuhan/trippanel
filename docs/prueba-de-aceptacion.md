# Prueba de aceptación con un viaje ficticio

Esta guía recoge los escenarios de aceptación y el historial de versiones. Para v0.11.0 consulta la [matriz vigente y los comandos de comprobación](aceptacion-v0.11.0.md). Los escenarios históricos describen qué comprobar manualmente cuando la prueba original no tiene una equivalencia directa en la suite actual.

¿Puede el grupo saber qué vuelo tomar, cuánto margen le queda y quién puede abrir el billete? Ejecuta el recorrido en TripPanel y conserva los resultados de cada versión. El [lote de entrada](../fixtures/replay-viaje.json) contiene las reservas iniciales y los cuatro mensajes tal como se reciben. Esta página contiene los resultados esperados y queda en manos de quien evalúa.

Consulta también la [matriz de la candidata 0.9.0](aceptacion-v0.9.0.md) para ver las últimas mediciones y las comprobaciones pendientes en dispositivos físicos.

## Preparar el viaje

1. Crea un viaje vacío para el 6 de febrero de 2027 con la zona `Asia/Manila` y los miembros del lote. Alex y Sam tienen permiso para revisar la reserva compartida. Noa puede consultar el horario del grupo. Los permisos para leer los campos privados de cada reserva figuran en `private.allowedMembers`.
2. Introduce el vuelo de Alex por el asistente y adjunta su [billete inicial](../fixtures/billete-vuelo.pdf). Sam sube el [billete de ferry](../fixtures/billete-ferry.pdf) y revisa los campos extraídos. Rai introduce el traslado y la estancia a mano. Luz introduce por separado su reserva del mismo vuelo. Para evaluar la importación PDF, entrega al importador el archivo y contrasta su salida con la reserva del JSON.
3. Comparte con Noa las horas de ambas reservas de vuelo por enlace y por calendario. Guarda los identificadores de sus dos eventos ICS, la versión inicial de cada reserva y el recuento inicial de avisos. Entrega los mensajes de uno en uno al mismo canal de entrada. En el ensayo, el remitente de la aerolínea está verificado y la agencia es una fuente secundaria. Desactiva la aplicación automática para poder probar la aprobación simultánea.

## Pasos y tiempos del recorrido móvil

La CI parte de un viaje vacío con cinco perfiles independientes. Mide desde que cada viajero abre «Añadir reserva» hasta que el formulario se cierra tras guardar. Cuenta cada pulsación, selección de archivo, cambio de opción o campo completado. Los campos que ya tienen el valor correcto requieren cero acciones. Para el asistente mide la llamada a `add_booking` con el PDF y una credencial ya emitida. La preparación del viaje y la escritura de instrucciones para un asistente quedan fuera del cronómetro.

Mediana de tres ejecuciones locales el 3 de diciembre de 2026, con una base nueva por ejecución. Se usaron Chromium 151, una pantalla emulada de 390 × 844 y el servidor en loopback sobre macOS ARM64. Los milisegundos miden la respuesta del recorrido automatizado. El tiempo de lectura y decisión de una persona requiere una prueba con viajeros.

| Tarea | Acciones | Mediana local |
| --- | ---: | ---: |
| Alex aporta el vuelo compartido y su PDF por MCP | 1 llamada | 2 ms |
| Luz registra a mano su reserva del mismo vuelo | 9 | 159 ms |
| Sam sube el PDF del ferry y confirma la extracción | 7 | 278 ms |
| Rai registra el traslado con duración pendiente | 7 | 192 ms |
| Rai registra la estancia | 7 | 165 ms |
| Sam encuentra el vuelo confirmado de las 13:00 desde «Hoy» mediante su localizador | 3 | 56 ms |
| Sam abre la copia guardada, guarda el PDF y abre la primera página sin red | 3 | 317 ms |

Para repetirlo, instala las dependencias de navegador de la CI y ejecuta `go run ./cmd/webcheck acceptance_browser.cjs`. El ensayo entrega los cuatro correos por la entrada local del MTA, repite la tercera entrega y usa dos sesiones para aprobarla a la vez. Comprueba los avisos por persona, los identificadores y horarios del calendario y los bytes del PDF que abre el visor. La preparación de la copia HTML se hace en línea. Para abrirla, el ensayo arranca un perfil nuevo con la red desactivada. Los resultados de cada arquitectura se imprimen en el paso de Chromium de la CI. [Ensayo de aceptación](../tests/acceptance_browser.cjs) · [Dependencias y ejecución en CI](../.github/workflows/ci.yml)

### Copia y billete con WebKit en macOS

Con Playwright, WebKit y Tesseract instalados en macOS, ejecuta `TRIPPANEL_ACCEPTANCE_BROWSER=webkit go run ./cmd/webcheck acceptance_browser.cjs`. El recorrido usa las mismas cinco personas y cuatro entregas de correo. Sam descarga la copia HTML y cierra el perfil. Un perfil nuevo bloquea HTTP y HTTPS, comprueba el bloqueo contra el servidor local y abre el archivo. Debe mostrar la hora confirmada de las 13:00 y la última sincronización. Al pulsar **Guardar billete PDF** se recuperan los mismos bytes que subió Sam.

El 3 de diciembre de 2026 se comprobó en WebKit 26.6 sobre macOS ARM64. WebKit reconoció el PDF y el renderizador de macOS dibujó la primera página. Tesseract leyó en ella el identificador ficticio `DOC-FERRY-28`. [Ensayo reproducible](../tests/acceptance_browser.cjs)

### Abrir el billete desde Archivos de iPhone

En un iPhone 17 simulado con iOS 26.5, Archivos mostró el horario y la fecha de actualización del HTML de `v0.1.0`. Al tocar **Guardar billete PDF**, la vista previa siguió mostrando la agenda. Con esa versión, antes de salir se puede descargar el itinerario en PDF y elegir el ferry en **Descargar ZIP con JSON**. Archivos permite descomprimir el ZIP y abrir el original en `adjuntos`.

En la candidata, Sam marca el ferry y pulsa **Guardar agenda y billetes (ZIP)**. Para repetir el ensayo, guarda la descarga en Archivos y toca el ZIP. Cierra TripPanel y, sin conexión, abre `viaje.html` en la carpeta descomprimida. Comprueba el vuelo de las 13:00, la hora de actualización y la ruta del billete junto al ferry. Vuelve a la carpeta y abre `adjuntos/0001.pdf`. La primera página debe mostrar Tagbilaran, Cebú y `DOC-FERRY-28`.

El 3 de diciembre de 2026 se usaron el HTML y el ZIP generados por la API con los permisos de Sam. Con el servidor de pruebas apagado, Archivos descomprimió la carpeta y el visor del simulador mostró el marcador del PDF. En Chromium y WebKit se comprueban la descarga desde el formulario, el enlace relativo de la agenda y los bytes del original. La prueba en un iPhone físico en modo avión queda pendiente. [Recorrido web](../tests/acceptance_browser.cjs) · [Pruebas de permisos y billetes compartidos](../internal/domain)

## Qué debe observarse en cada paso

| Entrada o acción | Resultado que se comprueba antes de continuar |
| --- | --- |
| Reservas iniciales | Un viaje y cinco reservas con su fuente. Alex ve su ferry, traslado, vuelo y estancia en **Para mí**. Las dos reservas del TPF204 muestran 15:40 y cierre a las 14:55. Tienen distintos viajeros, localizadores e identificadores de calendario. |
| Entregar `m01` con el mismo PDF | Se reconoce el billete de Alex. Siguen las cinco reservas y el mismo evento ICS con la misma hora. El contador de avisos de cambio permanece en su valor inicial. |
| Entregar `m02` | Hay una oferta pendiente para Alex, Sam y Rai. Ambas reservas y sus eventos ICS siguen a las 15:40. |
| Entregar `m03` y aprobar la propuesta una vez | Solo la reserva de Alex, Sam y Rai cambia al TPF202, con salida a las **13:00** y cierre de equipaje a las **12:15**. Desde la llegada del ferry a las **11:50** quedan **25 minutos brutos**. El traslado tiene duración desconocida. El evento ICS conserva su identificador. Luz sigue en el TPF204 a las 15:40 con cierre a las 14:55 y su evento intacto. |
| Entregar `m04` | Se abre una discrepancia con la fuente y su hora de las 13:50. La agenda y el calendario conservan las 13:00 confirmadas para el grupo de Alex. La reserva de Luz permanece intacta. |
| Guardar el viaje como Sam y desconectar el dispositivo | Tras cerrar y volver a abrir la aplicación sin red, Sam ve el horario confirmado, la última sincronización y el billete de ferry que seleccionó para descargar. |

## Buscar un billete y revisar su historial

Antes de aprobar el cambio, abre **Viaje → Confirmado → Reservas y billetes**. Alex encuentra dos reservas al buscar `cebu tpf204` y una al elegir Luz como viajera. La selección **Solo con billete disponible** deja vacía esta última vista. Tras aprobar `m03`, Alex puede localizar su reserva mediante `FICT-A7`, descargar el billete anterior y ver quién aprobó el nuevo horario. Noa puede encontrar el vuelo TPF202 de las 13:00 como miembro del grupo. El localizador, el historial privado y el original de Alex quedan fuera de sus resultados. [Ensayo de búsqueda y permisos en Chromium](../tests/directory_browser.cjs)

## Dos aprobaciones y un reintento

En un viaje limpio, repite los pasos hasta recibir `m03`. Alex y Sam abren la misma propuesta pendiente y leen la misma versión. Con dos sesiones independientes, prepara ambas aprobaciones y envíalas juntas sin recargar ninguna sesión. Deja terminar el procesamiento de calendario y avisos. Después vuelve a entregar `m03` con el mismo identificador y espera de nuevo.

Comprueba los contadores **después de la carrera y después del reintento**. Respecto al instante anterior a las aprobaciones debe haber un solo cambio de horario aplicado en el historial, una sola actualización del mismo evento ICS y un aviso de cambio para cada uno de Alex, Sam y Rai. Luz y Noa reciben cero avisos de ese cambio. La segunda sesión ve la decisión ya aplicada o puede recargarla. Dos intentos pueden constar en el registro de auditoría.

## Permisos de lectura

- **Recuperación de una copia.** Guarda una copia con el calendario compartido y una invitación pendiente. Canjea la invitación, revoca el enlace y restaura la copia en una instancia de prueba. Desde perfiles distintos, comprueba que tanto el enlace antiguo como la invitación canjeada devuelven 404. El titular vuelve a compartir el calendario y emite otra invitación. El nuevo enlace debe servir los mismos eventos, y la persona invitada debe recuperar el rol previsto. [Prueba de recuperación con Account](../internal/domain/identity_fixture_test.go)
- **Control positivo.** Alex abre su reserva, ve `FICT-A7` y `NOTA-LILA-42`, descarga el PDF y encuentra dentro `DOC-VUELO-73`. Luz puede consultar su propio localizador `FICT-B9`.
- **Enlace y calendario.** Abre el enlace de Noa en una sesión limpia y descarga el ICS. Deben aparecer las salidas vigentes de las 13:00 y 15:40. Inspecciona el contenido entregado, incluidas las respuestas que alimentan la vista y el ICS tras desplegar sus líneas. Busca ambos localizadores, la nota, el marcador del PDF y enlaces de descarga de billetes. Todos deben estar ausentes. Comprueba también el texto de los avisos de cambio.
- **Acceso directo al documento.** Abre la URL del adjunto de Alex con la sesión de Noa y con un cliente que solo tenga el enlace de lectura. En ambos casos el servicio debe denegar la descarga y devolver cero bytes del billete. Revoca el enlace y el feed y vuelve a solicitarlos desde un cliente nuevo para comprobar la revocación en el servidor.

## Ejecutarlo en el prototipo local

Pulsa **Abrir viaje de ejemplo**. La demo carga las cinco reservas iniciales con sus billetes y atribuciones. En **Cambios**, pulsa **Recibir siguiente mensaje** tres veces. Abre la fuente y aprueba la reprogramación. Recibe el cuarto mensaje y consulta **Hoy** para verificar el margen. En **Viaje → Todo el grupo** aparecen los dos vuelos.

Para probar la carrera con dos personas, inicia otra demo desde **Mis viajes**, invita a Sam desde **Grupo de viaje** y abre el enlace de un solo uso en un perfil de navegador independiente. En **Compartir → Ver qué se compartirá**, comprueba los horarios antes de crear el enlace. Al crearlo, abre el resumen desde otro perfil y compara las reservas con la vista previa. Revoca el acceso y comprueba que tanto el resumen como el calendario dejan de abrirse desde ese perfil. La descarga de **Guardar copia** produce un HTML autónomo e incluye únicamente los billetes seleccionados.

Desde la raíz del repo, `npm run build:web && go test -race ./...` ejecuta las pruebas HTTP con SQLite temporal y sesiones independientes. Incluyen aprobaciones simultáneas, reentrega del mensaje, permisos de documentos, enlaces revocables y una propuesta que quedó desactualizada.

Tras aprobar `m03`, Alex puede abrir **Guardar copia**, seleccionar el ferry y descargar el ZIP. En `viaje.json`, la reserva `flight-a` debe salir a las 13:00 y figurar una conexión de 25 minutos brutos. El archivo listado en `attachments` debe coincidir byte a byte con el billete descargado desde la reserva. Noa debe poder exportar la agenda compartida y obtener una denegación si intenta incluir el billete de Alex. [Formato de la exportación](../README.md#exportar-la-agenda-en-json-y-los-billetes-originales)

En **Guardar copia → Itinerario en PDF**, Alex descarga **Todo el grupo** con las horas 13:00 y 15:40 y sin localizadores. Al elegir **Para mí** y marcar la casilla de detalles privados, el PDF de Alex incluye su vuelo a las 13:00, el cierre de equipaje a las 12:15, los 25 minutos de margen bruto y `FICT-A7`. Noa puede descargar el horario del grupo. Aunque marque esa casilla, su PDF omite los localizadores de Alex y Luz. Cada página del PDF indica su número y el total. [Descargar el itinerario](../README.md#descargar-el-itinerario-en-pdf)

Para comprobar la extracción, abre un viaje vacío, añade a las personas de prueba y sube el PDF de ferry por **Añadir reserva → Importar reservas**. Antes de confirmar, verifica el origen Tagbilaran, el destino Cebú, la salida 09:50, la llegada 11:50 y la fecha 2027-02-06. Cierra la revisión y comprueba que la agenda sigue vacía. Sube de nuevo el mismo archivo, corrige un campo, selecciona los viajeros y confirma. Debe quedar una única reserva atribuida a la persona que lo subió, con fuente PDF y el billete original. Repite el recorrido con una captura para verificar que es posible corregir errores de OCR.

Para comprobar el canal de asistente con dos personas, crea una credencial de aportación para Alex y otra de lectura y revisión para Sam desde sus respectivas sesiones. Comprueba que Alex puede aportar un vuelo que incluye a Sam y un cambio de hora, y que Sam puede revisarlo y aprobarlo. Repite la aportación con el mismo `requestId` y verifica que la reserva y el aviso siguen siendo únicos. La prueba `go -C tests/mcpsdk test -count=1 ./...` recorre ese flujo con dos clientes del SDK oficial y una base temporal. El aviso comprobado en esta versión es el que se guarda dentro de la aplicación. Conserva para cada versión la agenda antes y después, los dos eventos ICS y los contadores de historial y avisos.

### Importar un correo desde el asistente

Con el dominio de correo entrante desactivado, entrega al asistente de Alex un `.eml` con el PDF del ferry y pide que lo importe en el viaje. Repite la llamada con el mismo `requestId`. Abre **Cambios → Abrir bandeja** y comprueba que hay un solo recibo y que el PDF coincide con el del mensaje. Sam debe poder consultar su itinerario y tener denegado ese recibo personal de Alex.

Importa después la reprogramación del vuelo de las 15:40 a las 13:00. Aunque Alex tenga una regla activa para el remitente, el mensaje aportado por MCP debe dejar el cambio pendiente y el horario vigente en las 15:40. El asistente recibe el identificador del recibo. [Recorrido con dos clientes MCP](../tests/mcpsdk) · [Recuperación del adjunto tras volver a la imagen anterior](../cmd/imagecheck/main.go)

En el ensayo ARM64 del 4 de diciembre, dos llamadas simultáneas importaron el mismo EML de 4 MiB con identificadores de operación distintos. Se recuperó un solo recibo y el PDF original. Un mensaje de 4 MiB más un byte se rechazó. El pico del contenedor fue de 101,2 MiB con un límite de 384 MiB, cero swap y cero eventos OOM. En el ensayo de retorno, `v0.2.1` pudo leer el recibo y servir el mismo adjunto al titular. La restauración independiente conservó esos permisos.

### Todos los viajes desde un asistente

En la pantalla de inicio, abre **Asistentes** y crea para Alex una credencial con lectura, aportación, gestión y borrado. Pide al asistente la lista de viajes: debe incluir el de Filipinas, con su papel e indicando que lo creó Alex. Pídele que cree «Oporto» y repite la petición con el mismo `requestId`: debe existir un solo viaje, y lo gestiona Alex. Cambia su nombre por MCP y comprueba que la web muestra el nuevo. Si pides un itinerario sin indicar el viaje, el asistente debe recibir la petición de indicarlo.

Invita a Noa como lectora del viaje de Filipinas y crea también para Noa una credencial de todos sus viajes con los mismos permisos. Su asistente puede leer el itinerario, pero añadir una reserva se deniega por su papel. Tampoco puede editar ni borrar el viaje, porque no lo creó Noa. Un viaje del que no es miembro le responde que no está disponible.

Pide al asistente de Alex que borre «Oporto». La primera respuesta trae el nombre, el número de reservas, quién pierde el acceso y un código que caduca a los 10 minutos, y el viaje sigue en la web. Un código alterado, caducado o de otra credencial debe rechazarse. Con el código correcto, el viaje desaparece para todo el grupo y repetir la llamada da que no está disponible. Las copias de seguridad conservan el viaje hasta que rotan.

En **Asistentes**, cada credencial indica si vale para todos los viajes o para cuál, y su último uso. Revoca la de Alex y comprueba que la siguiente llamada se rechaza. [Pruebas HTTP](../tests/mcpsdk) · [Recorrido con el SDK oficial](../tests/mcpsdk) · [Pantalla de inicio en Chromium](../tests/assistants_browser.cjs)

Para el retorno, crea con la v0.4.0 un viaje por MCP y una reserva, y arranca la v0.3.0 sobre la misma base. Los dos viajes y la reserva siguen ahí, pero ninguna credencial funciona en esa versión. Crea una credencial de la v0.3.0 y vuelve a la v0.4.0: la de todos los viajes vuelve a valer y la antigua queda limitada a su viaje. Una copia restaurada conserva los viajes y exige credenciales nuevas. [Ensayo del retorno a v0.3.0](https://github.com/Ulzuhan/trippanel/tree/v0.10.0/tests)

### Cambiar o borrar un viaje desde Ajustes

En un viaje vacío creado por Alex, abre **Ajustes**, cambia el nombre, la fecha y la zona horaria y guarda. Añade una reserva: la zona horaria queda bloqueada y el nombre y la fecha se pueden seguir cambiando. Sam, que entró por invitación, no ve **Ajustes**. Para borrarlo, escribe un nombre distinto y comprueba el rechazo. Con el nombre exacto, el viaje desaparece de **Mis viajes** de Alex y Sam pierde el acceso. [Pruebas HTTP](../internal/domain/migration_test.go)

### Votación de una idea compartida

Alex comparte la visita al mercado. En **Viaje → Ideas → Todo el grupo**, Alex elige **Me apunto** y Rai elige **Paso**. Noa, con acceso de lectura, debe ver un voto en cada opción. Rai retira su respuesta con **Sin votar**. Cuando Alex cambie la fecha de la visita, ambos contadores deben volver a cero. Un voto enviado desde una pestaña que aún muestre la fecha anterior debe pedir revisar el plan. El calendario compartido conserva los mismos eventos durante todo el recorrido. [Prueba con sesiones concurrentes](../internal/domain) · [Prueba móvil con tres perfiles](../tests/idea_votes_browser.cjs)

### Terminales, muelles y equipaje del billete

1. Pega un vuelo de Manila a Cebú con `Departure terminal: Norte 2`, `Terminal de llegada: Sur 1` y `Baggage allowance: BOLSA-PRIVADA`. Revisa los campos y asigna el tramo a Alex. Si el texto indica dos terminales distintas para la salida, el campo debe quedar vacío para revisarlo.
2. Importa un ferry por CSV con los muelles Norte 3 y Sur 4. Como Noa, consulta las cuatro ubicaciones en la agenda compartida y el calendario. Al importar ese ICS en un viaje nuevo deben recuperarse los puntos con su tramo. En el HTML sin conexión siguen visibles ambos muelles.
3. Abre el PDF personal de Alex con los detalles privados y comprueba el equipaje incluido. Repite desde el perfil de Noa y desde el enlace compartido. El equipaje solo debe aparecer en el PDF autorizado. En Chromium, corrige el muelle durante la revisión del ferry y busca el valor corregido en **Reservas y billetes**. [Prueba HTTP y PDF](../internal/domain) · [Recorrido móvil](../tests/paste_browser.cjs) · [Retorno y restauración](https://github.com/Ulzuhan/trippanel/tree/v0.10.0/tests)

### Planos de terminales en Filipinas

1. En el viaje de ejemplo de Alex, busca el localizador ficticio `FICT-A7` y abre la reserva. En **Plano de salida** aparecen T1 y T2 de Mactán-Cebú. Elige **T2 · planta 0** para encontrar el punto de información de llegadas y los aseos cartografiados. **Plano de llegada** muestra el edificio de pasajeros de Busuanga. Las ubicaciones del viaje de Luz son independientes.
2. Crea un vuelo de `Manila (MNL)` a `Tokio (NRT)` con salida en `Terminal 3`. El plano de Manila muestra T1, T2 y T3 y resalta la T3 indicada en el billete. La vista de la planta 2 de T3 muestra un aseo marcado como accesible en OpenStreetMap. La guía de ANA se abre en línea. Si una reserva solo dice «Manila», hacen falta el código, el nombre del aeropuerto o unas coordenadas visibles que lo sitúen.
3. Descarga el HTML con el mapa y ábrelo en modo avión. Comprueba que puedes cambiar de planta y leer la leyenda. Descárgalo de nuevo sin mapa y abre también el resumen público. Ambos omiten los planos. [Recorrido móvil con Chromium](../tests/terminal_maps_browser.cjs)

Los edificios y servicios proceden de dos lecturas de OpenStreetMap del 3 de diciembre de 2026. El extracto conserva los identificadores OSM originales, las geometrías y la fecha de cada lectura. Para reproducir el archivo que incluye la web, ejecuta `go run ./cmd/terminals fixtures/terminales-filipinas.json web/terminal-geometry.json`. La distribución de estos datos y sus contornos está sujeta a ODbL 1.0. [Extracto utilizado](../fixtures/terminales-filipinas.json) · [Generador](../cmd/terminals/main.go) · [Licencia de los datos](https://opendatacommons.org/licenses/odbl/1-0/)

Cada planta indica los servicios que tienen un nivel y una posición cartografiados. Para itinerarios interiores de Cebú se puede abrir el mapa del proveedor desde el propio plano. En Manila, la guía de ANA cubre las llegadas y salidas de la T3. La asignación de terminal de cada vuelo procede de su billete. [Mapa de pasajeros de Cebú](https://www.livingmap.com/use-cases/transport/case-study-mactan-cebu-airport) · [Guía de ANA en Manila](https://www.ana.co.jp/es/mx/travel-information/airport-and-city-info/manila/)

### Consultar el estado de un vuelo sin coste

1. Crea un billete con dos tramos. El primero sale el 6 de febrero a las 23:40 como `5J 584` y llega el día 7. El segundo sale el día 8 como `PR-1844`. Abre cada reserva y despliega **Consultar puntualidad y retrasos**. FlightStats debe recibir respectivamente los días 6 y 8, y Flightradar24 debe mostrar la ficha del número elegido. Compara la ruta y la fecha con tu billete en la web del proveedor. La cobertura de vuelos muy lejanos o antiguos depende del servicio.
2. Copia el enlace del primer tramo. Contiene el número público y la fecha. La consulta externa se inicia cuando abres el enlace. El destinatario puede abrirlo sin acceso a tu viaje. Si el campo de vuelo contiene el localizador de la reserva o un código que TripPanel no reconoce, se ofrece la búsqueda manual de Skyscanner.
3. Abre la copia HTML en modo avión. Conserva los enlaces para cuando vuelva la cobertura. El resumen público del viaje y los perfiles sin acceso al billete omiten el enlace personalizado. [Recorrido móvil y comprobación de los datos salientes](../tests/flight_status_browser.cjs)
4. Importa el vuelo TP204 del CSV de TripWaffle en el viaje de Filipinas. La salida del billete es el 7 de febrero a las 00:45 en Tokio. La agenda de Manila muestra el 6 a las 23:45, el calendario exporta `20270206T154500Z` y FlightStats recibe el día 7. Propón adelantar el vuelo a las 22:45 de Manila. Tras aprobar el cambio, la consulta corresponde al día 6 en Tokio. [CSV de prueba](../fixtures/tripwaffle-tripit.csv) · [Prueba del calendario y del horario aprobado](../internal/domain)
5. En una reserva sin zona de salida, cambia **Fecha de salida en el aeropuerto de origen** al día que figura en el billete. Abre FlightStats y copia el enlace. Ambos usan el día elegido. Al reabrir la reserva se recupera la sugerencia de la agenda. [Recorrido de la consulta en línea y sin conexión](../tests/flight_status_browser.cjs)
6. Guarda un vuelo con su origen, destino, salida y localizador privado, dejando en blanco el número comercial. Un lector ve el trayecto en la agenda. Cuando la aerolínea facilite el número, propón incorporarlo y aprueba el cambio. Comprueba que puedes abrir el seguimiento desde la misma reserva. El calendario debe incluir el número confirmado y omitir el localizador. Repite con un billete de varios tramos que comparta un localizador. [Prueba de reservas nuevas y anteriores](../internal/domain) · [Recorrido en Chromium](../tests/flight_status_browser.cjs)
7. En `v0.2.0`, crea un vuelo ficticio que repita su localizador privado en el número de vuelo. Actualiza, guarda otro vuelo solo con localizador y vuelve a `v0.2.0` sobre el mismo volumen. Alex conserva ambas referencias en el detalle privado. Abre el calendario compartido y comprueba que ambas se omiten. Las copias descargadas antes de la actualización conservan su contenido original. [Ensayo de retorno por digest](../cmd/imagecheck/main.go)

8. Guarda el vuelo de Cebú a Manila con su localizador y sin número comercial. Desde **Mi cartera**, añade el pase de prueba que lleva esa referencia y la misma salida. Abre **Consultar datos de embarque** y después **Consultar puntualidad y retrasos**. El enlace fechado debe usar el vuelo 5J572 del pase. Si la reserva carece de zona de origen, introduce el día de salida. La consulta externa debe comenzar al abrir el enlace y la agenda del grupo debe conservar la reserva original. Repite con un pase de otra hora y con un número que coincida con el propio localizador. Ninguno debe generar un enlace personalizado. [Prueba con un pase firmado](../tests/wallet_browser.cjs) · [Casos de identificación del vuelo](../internal/domain/booking_test.go)

El 4 de diciembre de 2026, Chromium y WebKit comprobaron que al abrir el enlace del pase de prueba salía una sola petición con el vuelo y la fecha, sin cabecera de procedencia ni localizador. En la VM ARM64, tres viajeros guardaron el mismo pase en sus carteras y SQLite conservó una sola copia del archivo. Con la imagen de la revisión `8bfdcada`, la prueba de las tres carteras alcanzó 34,9 MiB en el ensayo con `v0.2.1` y 33,9 MiB en el ensayo con `v0.2.0`. Ambos retornos recuperaron permisos y billetes con un límite de 384 MiB y swap desactivada. [Prueba en navegador](../tests/wallet_browser.cjs) · [Prueba de la imagen](../cmd/imagecheck/main.go)

### Alertas personales de precio y asiento

1. En el vuelo de Cebú, abre **Alertas de precio y asiento**. Al pulsar los enlaces, Google Vuelos y ExpertFlyer reciben una visita a su página de inicio de seguimiento. La ruta, el localizador y la dirección del viaje se quedan en TripPanel. El viajero introduce la búsqueda en el proveedor.
2. Desde **Guardar un correo de alerta**, importa como alerta personal de precio un EML con el localizador ficticio `FICT-A7`, otro horario y un PDF. Comprueba que su texto y billete son accesibles para el titular, que Sam carece de acceso a ese recibo y que el calendario conserva los mismos bytes.
3. Reenvía un correo adjunto con el asunto exterior `RV: [TripPanel asiento] Ventanilla disponible`. Repite la entrega y comprueba que hay un único recibo para ese aviso. Descártalo y repite la entrega. El recibo sigue descartado y los adjuntos se han eliminado. [Pruebas HTTP y de correo](../internal/domain) · [Recorrido móvil](../tests/flight_status_browser.cjs)

### Visados y derechos en Filipinas

1. Desde un vuelo o desde **Preparativos**, abre **Visados y derechos en Filipinas**. Selecciona turismo de adulto con pasaporte ordinario. Compara España con 30 y 31 días y Brasil con 59 y 60. La respuesta debe advertir cuándo la estancia propuesta supera el plazo inicial. Cambia a **Otra nacionalidad o caso especial** para consultar la política aplicable.
2. Elige **Incidencia y compensación aérea** para un vuelo nacional con operador filipino. Prueba un retraso en la terminal de 119, 120, 239 y 240 minutos. Al alcanzar las cuatro horas, comprueba cómo cambia la respuesta cuando confirmas que la causa es atribuible a la compañía. Para una denegación involuntaria por sobreventa, compara un vuelo nacional con una salida internacional. Cambia después a una llegada operada por una aerolínea extranjera y comprueba que la guía remite al ámbito del país de salida.
3. Abre el formulario oficial de reclamaciones. El enlace usa una dirección fija y omite los datos del billete, las respuestas y la página de procedencia. Descarga la copia HTML con la guía marcada y ábrela sin red. La consulta empieza en blanco. Puedes completarla sin descargar archivos adicionales. Repite la exportación con la casilla desmarcada para obtener el itinerario sin la guía. [Prueba con Chromium móvil](../tests/passenger_guide_browser.cjs)

La edición del 3 de diciembre de 2026 recoge las 157 nacionalidades que la política filipina enumera para la exención general y los dos convenios de estancia inicial de 59 días incluidos en esa lista. Para menores, tránsito, documentos especiales y otros regímenes se consulta la política oficial. Las secciones 3, 11, 12 y 13 del reglamento aéreo distinguen ámbito, sobreventa, cancelación y retraso. La copia sin conexión conserva la fecha y los enlaces de la edición descargada. [Política de visados](https://evisa.gov.ph/page/policy) · [Reglamento aéreo filipino](https://cab.gov.ph/component/zoo/item/economic-regulation-no-9-as-amended-air-passenger-bill-of-rights?Itemid=101) · [Resumen de derechos](https://www.cab.gov.ph/summary-of-the-rights-of-air-passengers)

El portal de reclamaciones del CAB mostró una comprobación de navegador en el ensayo automatizado. En la misma guía figuran el correo del organismo y una copia de su reglamento que Philippine Airlines pone a disposición de los pasajeros. La prueba de privacidad intercepta el enlace saliente antes de cargar el formulario. [Formulario del CAB](https://complaints.cab.gov.ph/) · [Copia del reglamento, PDF de 27 páginas](https://www.philippineairlines.com/content/dam/palportal/media/pdf/APBR%20SIGNED%20ER%20NO%209%20AS%20AMENDED.pdf)

### Tren nocturno y conexión

En el viaje de Filipinas, añade un tren ficticio que sale a las 22:35 del 5 de febrero y llega a las 08:50 del día 6. Asigna el billete a Alex e indica el tren REX 82, el andén 6B y un asiento privado. En la agenda de Alex debe haber 60 minutos hasta el ferry de las 09:50. Al buscar por REX 82 se abre el detalle del tren. Asigna coordenadas a la estación y comprueba el filtro por día del mapa. El PDF personal de Alex puede incluir el asiento. El resumen compartido, el calendario, el recordatorio de correo y la vista de Noa deben omitirlo. [Recorrido HTTP](../internal/domain) · [Navegador móvil](../tests/train_browser.cjs) · [Preferencias de correo](../internal/domain)

### Confirmaciones en español e inglés

El corpus contiene seis confirmaciones ficticias con el texto de origen y los campos esperados. Pega cada texto en **Añadir reserva** y comprueba que el borrador conserva el original. La salida del ferry a las «7:30PM» debe aparecer a las 19:30, la entrada «12:00 PM» a las 12:00 y el traslado «12:00 a. m.» a las 00:00. La fecha «03/04/2027» y una salida pendiente quedan por completar. La prueba también comprueba que dos salidas distintas, una AM y otra PM, producen un conflicto cuando llegan en un aviso de reprogramación. [Casos y campos esperados](../fixtures/confirmaciones-es-en.json) · [Prueba del recorrido](../internal/domain)

### Cambio de día y llegada después de medianoche

1. En dos copias del viaje de Filipinas, usa el aviso ficticio en español para una y en inglés para la otra. Importa primero el aviso con su frase de oferta y luego con la de confirmación pendiente. El calendario debe conservar el vuelo del 6 de febrero a las 15:40.
2. Entrega el aviso completo sin esas frases. Una regla de remitente verificado también debe dejar pendiente esta propuesta de cambio de día. En el móvil, compara la salida del 7 a las 23:30 y la llegada del 8 a la 01:10 antes de aprobar.
3. Tras la aprobación, el vuelo de Alex debe pasar a Q7202, con cierre a las 22:45. Luz conserva su vuelo del 6. Comprueba el mismo UID del evento, su secuencia 1 y tanto el inicio como el fin en UTC. Repite la entrega y la aprobación para comprobar que Alex recibe un solo aviso.
4. Prueba una fecha numérica ambigua, un cierre incompatible y una hora inexistente o repetida por el cambio de hora. Deben quedar para revisión. Abre además una propuesta pendiente creada en la revisión `7034aa5` que había omitido la fecha. El primer intento de aprobación prepara el cambio completo para revisarlo y conserva el itinerario vigente. [Corpus bilingüe](../fixtures/reprogramaciones-es-en.json) · [Recorrido móvil](../tests/mail_schedule_browser.cjs) · [Ensayo con el servidor anterior](https://github.com/Ulzuhan/trippanel/tree/v0.10.0/tests)

## Migración desde un calendario o un CSV

### CSV de TripWaffle para datos de TripIt

El 3 de diciembre de 2026 abrimos una copia local del conversor público de TripWaffle en Chromium sin red. Al seleccionar el JSON ficticio de la prueba, descargó `tripit-trips.csv` con dos viajes y cinco reservas, una de ellas incompleta. Guardamos los bytes de la descarga como `fixtures/tripwaffle-tripit.csv`. Su SHA-256 es `31439c2288e5311fffa59f20cdec4a3a566d1c7aa9f2e5a791f2bbeecfc06d95`. Para reproducirlo, selecciona el mismo JSON en **Convert tripit-export.json to CSV**. [Conversor](https://tripwaffle.com/tripit-exporter/) · [JSON ficticio de entrada](../fixtures/tripwaffle-tripit.json) · [CSV obtenido](../fixtures/tripwaffle-tripit.csv)

1. Carga el CSV en un viaje con zona `Asia/Manila`. El vuelo TP204 sale de Tokio el 7 de febrero a las 00:45. En el borrador debe salir el día 6 a las 23:45 y llegar el día 7 a las 04:35. El alojamiento conserva el 10 de febrero como fecha de salida y el tren conserva su asiento privado.
2. El exportador incluyó una fila para el viaje vacío y otra para un vuelo con datos parciales. Comprueba que el recibo explica la primera y que la segunda se puede completar a mano. El campo de hora debe seguir vacío cuando la fuente solo contiene una fecha.
3. Desde la cuenta de Sam, confirma el primer vuelo y selecciona únicamente a Sam. Solo Sam debe poder leer el localizador y la fila de origen, aunque Alex también figure en esa fila. Al volver a importar el mismo CSV desde la cuenta de Sam, la fila debe abrir la reserva guardada. El conversor identifica el viaje, y TripPanel reconoce cada reserva por los valores de su fila. Si esos valores cambian, revisa el nuevo borrador antes de confirmar. [Pruebas HTTP](../internal/domain) · [Recorrido móvil](../tests/migration_browser.cjs)

### Vuelos de un calendario de TripIt

Importa el ICS en un viaje de prueba. En un evento marcado `[Flight]` cuyo
título tiene la forma `TP204 NRT to CEB`, abre **Revisar**. Trabaja con los
dos aeropuertos y el número de vuelo que figuran en el título. Comprueba que
los horarios se muestran en la zona del viaje y elige los viajeros antes de
confirmar. Vuelve a cargar el archivo y abre la misma reserva desde **Ya
guardada**. El enlace compartido muestra el recorrido y el número de vuelo.
El localizador queda en el detalle de los viajeros autorizados.
[Prueba HTTP](../internal/domain) · [Exportar un viaje desde TripIt](https://help.tripit.com/en/support/solutions/articles/103000063293-export-an-individual-trip-to-your-calendar)

El 4 de diciembre de 2026 se importaron en una base temporal los 47 eventos
de la muestra histórica de `ical.js` y los siete del congreso ficticio de
Aerly. Se actualizaron los borradores creados por `409816d` volviendo a
cargar los archivos. Los 14 vuelos de la primera muestra y los dos de la
segunda recuperaron su número y sus dos aeropuertos con el mismo identificador
de borrador. Tras confirmar uno de los vuelos ficticios y volver a `409816d`,
la reserva conservó el recorrido y el calendario coincidió byte por byte.
Las muestras proceden de proyectos de terceros. Queda contrastar una
descarga de la versión actual de TripIt.
[Calendario histórico de ical.js](https://github.com/peterbraden/ical.js/blob/4ea191cf65207cfcddc7d451d2ff0f818a787558/test/test4.ics) · [Muestra y procedencia de Aerly](https://github.com/dpage/aerly/blob/5bb70f3787931b8b6cb00a2f1551402b41bdba5a/internal/importics/tripit_fixtures_test.go)

### Estancias de un calendario de TripIt

1. Importa un ICS que contenga `Check-in` y `Check-out` para un mismo hotel.
   Cuando el viaje de origen, el hotel y la dirección coinciden, abre la
   estancia y comprueba la hora de entrada y el día en que empieza la cita de
   salida. Si falta la dirección, ambas citas deben tener la misma referencia
   de reserva. La fuente privada permite revisar los dos eventos.
2. Repite la carga con los eventos en orden inverso y, después, con la salida
   sola. Ambos recibos deben abrir la misma estancia. Prueba también dos
   entradas posibles para una salida o dos referencias de reserva distintas.
   Revisa la fecha manualmente cuando el archivo sea ambiguo.
3. Confirma la estancia, modifica el día de salida en el archivo y vuelve a
   cargarlo. El recibo debe señalar el cambio y el calendario debe conservar el
   día confirmado. Un lector ajeno a la estancia recibe 404 al pedir la fuente.
   [Pruebas de la reserva y del recibo anterior](../internal/domain)

El ensayo del 4 de diciembre de 2026 cubrió seis estancias de la muestra
histórica y dos de los viajes ficticios de Aerly. Al actualizar desde `409816d`,
los 16 enlaces de borrador abrieron las ocho estancias correspondientes.
En el congreso ficticio se abrió la estancia en Chromium móvil. Tras confirmar
una sola reserva, volver a `409816d` y reactivar la candidata, se conservaron
las fechas y cada byte del calendario. Al reactivar la candidata, los enlaces
del recibo anterior volvieron a abrir la misma reserva.
[Calendario del congreso](https://github.com/dpage/aerly/blob/5bb70f3787931b8b6cb00a2f1551402b41bdba5a/internal/importics/testdata/tripit_conf_2026.ics) · [Calendario del ferry](https://github.com/dpage/aerly/blob/5bb70f3787931b8b6cb00a2f1551402b41bdba5a/internal/importics/testdata/tripit_ferry_2025.ics)

Para repetir la prueba de carga, prepara 100 hoteles ficticios con un nombre
y una dirección distintos por hotel. Pon primero los 100 eventos de salida
del día 9 y después las 100 entradas del día 6. Usa un UID distinto por
evento y la misma referencia de viaje en todos. Carga dos veces el ICS y
abre los 100 borradores. En Linux ARM64 se mantuvieron los 100 identificadores
y las tres noches de cada estancia. El contenedor alcanzó **29,0 MiB** de los
384 MiB asignados, con swap deshabilitada y cero procesos terminados por
falta de memoria. La imagen pasó también los retornos a `v0.2.0` y `v0.2.1`.

### CSV de itinerario de Tripsy

La muestra usa datos ficticios escritos con las columnas documentadas por Tripsy. La comparación con un archivo generado por la aplicación queda pendiente. [Archivo de prueba](../tests/fixtures/tripsy-itinerario-ficticio.csv) · [Especificación de la exportación](https://tripsy.help/article/93-exporting-your-itinerary)

1. Carga el archivo en el viaje de Filipinas con zona `Asia/Manila`. En esa zona, la agenda debe mostrar la salida de NRT el 6 de febrero a las 23:45 y la llegada a CEB el 7 a las 04:35. Comprueba el número TP204, el localizador privado y que puedes elegir a los viajeros.
2. Abre el tren y comprueba la salida del 14 de febrero a las 15:05. La visita con fecha `05/06/2027` debe pedir fecha y tipo. La fuente conserva el texto para resolverlo.
3. Confirma el vuelo para Sam, vuelve a cargar el mismo CSV y abre la reserva desde **Ya guardada**. El lector ajeno al vuelo debe carecer de acceso al localizador y la fuente. [Pruebas HTTP](../internal/domain) · [Recorrido móvil](../tests/migration_browser.cjs)

### CSV general y calendario

Para comprobar el cierre de equipaje entre zonas, comparte el calendario de
Filipinas y cárgalo en un viaje con zona `Europe/Madrid`. Para la salida del
6 de febrero de 2027 a las 15:40 en Manila y cierre a las 14:55, confirma
que el borrador indica 08:40 y 07:55 en Madrid. Guarda el vuelo y repite
la importación. Debe abrirse la misma reserva con 45 minutos de margen.
En un calendario antiguo de TripPanel que solo indique la hora del cierre,
el borrador conserva el texto original y pide comprobar la zona.
[Pruebas de importación](../internal/domain) · [Recorrido móvil al cruzar medianoche](../tests/migration_browser.cjs)

Exporta a ICS un viaje con una estancia en Casa Sol del 6 al 9 de febrero,
un tren nocturno desde Estación 1 hasta Terminal 4 y un traslado desde
Muelle 3 hasta el aeropuerto. Importa el archivo en otro viaje con la misma
zona horaria. En la estancia deben aparecer el alojamiento, la hora de
entrada y el día de salida. En el tren, comprueba ambas estaciones, el número
de servicio, el andén y la llegada al día siguiente. En el traslado, comprueba
los dos extremos. Asigna los viajeros, confirma las tres reservas y vuelve a
cargar el archivo. Deben abrirse las reservas ya guardadas. El asiento, los
localizadores y las notas privadas quedan fuera del calendario compartido.
[Prueba de exportación y reimportación](../internal/domain)

En el ensayo con `v0.2.1`, al volver a cargar el mismo ICS pendiente tras
actualizar, el borrador de la estancia recuperó el nombre y el día de salida.
Se confirmó desde la versión anterior y se restauró la base en otra ubicación.
La estancia conservó las tres noches y la reimportación abrió la reserva
existente. El enlace anterior a la restauración devolvió 404.

El 4 de diciembre de 2026, la candidata pasó el ensayo de actualización y
retorno en Linux ARM64 con las imágenes publicadas `v0.2.0` y `v0.2.1`.
Al volver a cada versión, el calendario conservó sus UID, horarios y contenido
público con el formato de esa versión. Al reactivar la candidata, el archivo
volvió a coincidir byte por byte. Con un límite de 384 MiB y sin swap, importar
dos veces un ICS de 200 eventos recuperó los mismos 200 borradores. Los picos
del contenedor en esa prueba fueron 27,4 MiB y 27,6 MiB, respectivamente.
[Ensayo con las imágenes](../cmd/imagecheck/main.go)

Para probar una migración, carga el CSV de ejemplo de la guía, revisa el horario y asigna el ferry a Alex. Vuelve a cargarlo y comprueba que abre la misma reserva. Si cambias la hora conservando el identificador, el recibo debe indicar que la fuente cambió y la agenda debe mantener la hora confirmada. Con un calendario en UTC, comprueba la fecha local en Filipinas después de cruzar medianoche. Reabre el borrador desde **Cambios** y comprueba que un lector ajeno a la reserva carece de acceso a la fuente. [Guía de importación](../README.md#importar-un-calendario-ics-o-un-csv) · [Prueba móvil](../tests/migration_browser.cjs)

## Interrumpir y retomar una carga de archivos

En el viaje de Filipinas abre **Añadir reserva → Importar reservas**. Selecciona una tabla de ferries con una fila válida y otra incompleta, y un correo EML. Pausa el lote durante el primer archivo. Recarga la web, entra por **Cambios**, abre tu recibo y selecciona el correo pendiente. Si eliges otro correo con el mismo nombre, la web te pide el original.

Abre el archivo CSV en el recibo. Comprueba que puedes guardar la fila válida para Alex y seguir viendo el error de la otra. Vuelve al lote y abre el correo para comprobar el remitente y los datos antes de asignar viajeros. Desde otra cuenta, comprueba que el recibo solo está disponible para quien lo creó. [Recorrido en Chromium](../tests/batch_import_browser.cjs) · [Permisos, caducidad y reintentos](../tests/batch_import_browser.cjs)

## Confirmación pegada y enlace del proveedor

Desde **Añadir reserva → Importar reservas → Pegar texto o enlace**, pega una confirmación de ferry con origen Bohol, destino Leyte, salida a las 10:35 y un enlace ficticio en una línea separada. Cierra el borrador y recupéralo desde **Cambios**. Corrige el destino a Leyte Sur, marca a Alex y confirma. En el detalle debe aparecer el destino corregido y **Ver aportación original** debe conservar el texto de Leyte. Una segunda prueba con solo un enlace debe abrir la revisión con tipo y fecha vacíos. El navegador solo contacta al proveedor si la persona abre el enlace. [Recorrido móvil](../tests/paste_browser.cjs)

La prueba HTTP repite dos confirmaciones simultáneas, comprueba el acceso del aportante y del viajero asignado y verifica la ausencia de la referencia privada en el enlace de lectura y el calendario. También prueba el descarte y la caducidad. El ensayo de imagen guarda una reserva y un borrador, vuelve a la imagen anterior y reactiva la candidata sobre el mismo volumen para recuperar ambos y sus permisos. [Pruebas HTTP](../internal/domain) · [Ensayo de actualización y retorno](../cmd/imagecheck/main.go)

## Enlaces de una reserva

1. Añade una estancia para Alex y Sam con **Enlace privado de la reserva** y, en **Más enlaces**, el de check-in y el de cómo llegar. En el detalle deben aparecer, en este orden, **Abrir enlace de la reserva**, **Hacer el check-in** y **Cómo llegar**. Sam debe ver los mismos tres. El navegador solo contacta al proveedor si la persona abre el enlace.
2. Añade otra estancia cuyo enlace de la reserva sea de Gmail. En el detalle de Alex solo debe aparecer **Consultar fuente original (solo tú)**. Sam, que viaja en esa reserva, no debe ver ningún enlace.
3. Abre el enlace de lectura en una sesión limpia y descarga su calendario. Ninguno de los enlaces debe aparecer en la página ni en el ICS.
4. Desde un asistente, crea una reserva con `add_booking` y un enlace de Gmail en `links`. La respuesta debe traer `sourceLinks: 1`. Lee el viaje con `get_itinerary`: no debe traer enlaces.
5. Vuelve a `v0.6.2` sobre el mismo volumen y cambia el horario de una reserva con enlaces. El enlace de la reserva sigue a la vista; los de check-in, cómo llegar y fuente original se conservan sin mostrarse. Al reactivar la candidata vuelven a aparecer, cada uno para quien le corresponde.

[Recorrido móvil](../tests/links_browser.cjs) · [Pruebas HTTP](../internal/domain) · [Ensayo de retorno](https://github.com/Ulzuhan/trippanel/tree/v0.10.0/tests)

## Captura y PDF simultáneos con 384 MiB

Envía una captura del billete de ferry de 6.000 × 4.000 píxeles mientras descargas un itinerario de treinta días. Comprueba que el borrador reconoce el ferry y la salida a las 09:50, que se recuperan los mismos bytes del original y que el PDF contiene la última fecha. El ensayo de imagen ejecuta ambas peticiones con 384 MiB y swap desactivada. La suite HTTP también ocupa los dos turnos, verifica las respuestas a una tercera petición y repite la carga después de un error. [Ensayo en contenedor](../cmd/imagecheck/main.go) · [Prueba de saturación y recuperación](../internal/domain)

El ensayo de aceptación repite la lectura del ferry con una fotografía JPEG CMYK de 24 megapíxeles adjunta a un correo. Comprueba el horario y compara los bytes del adjunto descargado con el original. Para la copia HTML sin conexión, el ensayo de imagen crea doce reservas con billetes de más de 2 MiB cada uno, selecciona todos y repite un identificador. Comprueba que hay doce adjuntos en orden de agenda, que sus SHA-256 coinciden y que el contenedor termina sin procesos eliminados por falta de memoria. La respuesta a una selección que incluya un billete sin permiso debe ser un error completo, sin datos de los otros billetes. [Ensayo de imagen](../cmd/imagecheck/main.go) · [Pruebas de correo y permisos](../internal/domain)

## Repetir el ensayo por correo

La suite HTTP construye mensajes MIME con las entradas del lote y adjunta el PDF real a `m01`. Entrega cada uno a Alex y Sam con cambios de cabeceras de transporte. Comprueba cuatro cambios compartidos, un solo cambio aplicado en el vuelo de Alex y el horario original del vuelo de Luz. La copia recibida por cada persona tiene un identificador privado. El contenido del correo tampoco aparece en el calendario público.

En un viaje vacío, importa un EML con el PDF del ferry. Selecciona ese adjunto, corrige el destino y confirma dos veces en paralelo. El viaje debe contener un único ferry, con la fuente **Correo**, el destino corregido y el PDF original. Repite la entrega después de descartar otro mensaje para comprobar que permanece descartado.

La prueba de entrega local genera una dirección ficticia y pasa el mensaje por la entrada estándar de `./trippanel inbound`. Con una regla autorizada, verifica que una reprogramación estructurada de remitente acreditado aplica una sola revisión. Prueba también un remitente declarado por el navegador, una hora anterior incorrecta, un reenvío y dos contenidos distintos con el mismo Message-ID. Revoca la dirección y comprueba que la siguiente entrega devuelve el código 67. Para reproducir las tres pruebas de correo ejecuta `go test ./internal/domain -run 'Mail|SMTP' -v`.

## Estancias sin hora y cierres el día anterior

1. En un viaje con zona `Europe/Madrid`, guarda una estancia para el 6 de febrero de 2027 sin hora de entrada. La agenda y las copias muestran **Hora pendiente**. El calendario registra la fecha y TripPanel omite el recordatorio. Confirma después la entrada a medianoche. Ahora debe aparecer **00:00**.
2. Añade un tren con llegada el día 6 a las 23:40. Crea un vuelo para el día 7 a las 00:15 con cierre de equipaje el 6 a las 23:25. La vista **Hoy** del día 6 muestra el cierre y avisa de que la llegada se produce 15 minutos tarde. El día 7 la agenda conserva la salida y la fecha original del cierre.
3. Prueba las horas del vuelo en `Asia/Manila` con salida el 7 a las 07:15 y cierre a las 06:25. La conversión debe producir las dos fechas anteriores en Madrid. Un cierre a las 02:10 del 28 de marzo o del 31 de octubre de 2027 en Madrid requiere revisión.
4. Cambia el cierre desde una copia sin conexión. La revisión compara fecha y hora juntas. Repite la carga tras aprobar y comprueba que se conserva una única revisión. [Pruebas de horarios, avisos y calendario](../internal/domain/booking_test.go) · [Pruebas de Hoy en español e inglés](../tests/today_offline_browser.cjs)

## Margen de una conexión

1. Abre el viaje de Filipinas como Alex. El ferry llega a las 11:50 y el vuelo inicial cierra equipaje a las 14:55. En **Estimar traslado**, introduce entre 20 y 35 minutos e indica de dónde sale el intervalo. Deben aparecer 185 minutos brutos y un margen estimado de 150 a 165 minutos.
2. Aprueba `m03`. El cierre pasa a las 12:15. Alex, Sam y Rai deben ver 25 minutos brutos y un margen de −10 a 5 minutos. Luz conserva su reserva independiente y carece de esa conexión. El grupo sabrá que el extremo lento del traslado llegaría diez minutos después del cierre.
3. Descarga la copia HTML de Alex y ábrela sin red. Conserva el margen de la última descarga. El enlace público, el calendario y la copia de Luz omiten esa estimación. Quita el intervalo como Sam y comprueba desde una nueva lectura como Alex que la duración vuelve a estar pendiente.
4. Un intervalo es una valoración del proveedor, de un mapa o de una persona. Si el operador ha configurado OSRM y ambas paradas tienen coordenadas, pulsa **Calcular en coche con el motor de rutas**. Comprueba la distancia, el tiempo y el mapa utilizado. **Usar este tiempo** rellena el formulario. Puedes ajustar el intervalo antes de guardarlo. Quita las coordenadas de una parada y comprueba que la estimación manual sigue disponible. Se omiten conexiones con salidas simultáneas ambiguas, horas inexistentes o repetidas por el cambio de hora, y esperas superiores a 24 horas.

La suite HTTP repite el guardado, comprueba permisos de lectura y escritura y rechaza una edición que parte de una versión antigua. La prueba de cambio horario usa una llegada antes del salto de primavera de Madrid y un cierre después. [Prueba de permisos y recálculo](../internal/domain) · [Prueba de horario y ambigüedad](../internal/domain)

## Recorrido entre el ferry y el vuelo de Cebú

1. En el viaje de ejemplo, crea dos ideas para el 6 de febrero. En la red ficticia de la CI, coloca «Mercado oriental» en 10,30 / 123,95 y «Museo occidental» en 10,30 / 123,92. Abre **Viaje → Ordenar paradas**. Elige como partida la llegada del ferry a Cebú y como destino la salida del vuelo de Alex. Con ambas visitas seleccionadas, el orden debe ser puerto, museo, mercado y aeropuerto, aunque hayas creado primero el mercado.
2. Guarda el recorrido en texto. La distancia en línea recta debe aparecer en kilómetros y el margen de la conexión debe ser de 185 minutos antes de la reprogramación. Descarga el HTML con el mapa y las ideas personales, abre el archivo en modo avión y repite el cálculo. Comprueba que el archivo funciona sin peticiones de red. Los horarios confirmados y el calendario se conservan.
3. Con el motor de ensayo disponible, elige **Tiempo de conducción**. Debe haber una sola petición de tabla para las cuatro paradas. Comprueba el orden, los tiempos por tramo, la edición del mapa y los minutos que quedarían para visitas y esperas. Prueba con otro perfil que carezca de acceso a la idea o a uno de los extremos. El servidor debe rechazar la consulta antes de enviarla a OSRM. Si el punto cambia mientras el formulario está abierto, debe pedir actualizar el viaje. [Recorrido móvil](../tests/day_route_browser.cjs) · [Prueba con OSRM real](../cmd/osrmcheck/main.go) · [Comprobación del orden óptimo](../tests/day_route.test.cjs)

4. Simula que el motor deja de responder entre la selección de visitas y el cálculo del recorrido. Pulsa **Calcular por distancia en línea recta** en el aviso. Deben conservarse el puerto, el museo, el mercado y el aeropuerto. Comprueba que se muestran kilómetros y que el navegador hace una sola petición al motor contando el intento fallido. [Prueba en navegador](../tests/day_route_browser.cjs)

## Ferry de medianoche sin cobertura

1. Crea un viaje con la zona de Manila y un ferry que salga el 6 de febrero a las 23:59 y llegue a las 00:10 del día 7. Como viajero, abre **Hoy** a las 23:58 de Manila en un móvil configurado con otra zona horaria. Desconecta la red.
2. A las 00:01, comprueba que **Hoy** muestra la llegada de las 00:10 y que la última sincronización conserva la fecha del día 6 a las 23:58. Abre la reserva. Desde otra sesión con conexión, aprueba un retraso de la llegada hasta las 00:30.
3. A las 00:11, cierra el detalle en el móvil. La agenda debe indicar que ya pasaron todos los tramos que conocía. Al reconectar, debe mostrar la llegada confirmada de las 00:30. El ensayo comprueba también que avanzar el reloj sin cobertura conserva el foco en el botón de la reserva y que la pestaña no hace peticiones de red. [Prueba de navegador](../tests/today_offline_browser.cjs)

## Agenda y mapa sin conexión

1. Abre el ejemplo con un perfil de Alex. En **Hoy**, comprueba que el primer billete corresponde al ferry y que **Cómo llegar** apunta al origen. Después de aprobar la reprogramación, verifica que el aviso aparece para Alex y Sam. Comprueba el horario de Luz desde su propia sesión.
2. En **Viaje** selecciona un día y abre **Mostrar mapa** en móvil. Guarda una ubicación en una reserva de Alex. Sam puede verla. Noa sigue viendo los nombres que el grupo comparte y carece de acceso a las coordenadas precisas. La edición de un punto conserva la versión del evento ICS.
3. Introduce un ferry con salida a las 23:50 y llegada al día siguiente a las 00:30. Selecciona el segundo día. La agenda muestra la llegada a las 00:30 y el mapa sitúa el destino si tiene coordenadas.
4. Guarda una idea privada con coordenadas. Selecciona **Ideas** para verla. Compártela y abre **Todo el grupo** con otra sesión. Vuelve a **Confirmado** y comprueba que añadir la idea no ha creado ninguna reserva, evento ICS ni aviso.
5. Descarga el HTML con **Incluir mapa**. Cierra la aplicación, desconecta la red y abre el archivo descargado. Cambia el día y compara las paradas numeradas con la lista. El calendario público y una copia descargada sin marcar esa opción omiten las coordenadas.
6. Con un proveedor de calles configurado, abre **Viaje** con las herramientas de red del navegador. La primera petición al proveedor debe coincidir con el clic en **Mostrar calles**. Compara los marcadores con la lista, filtra por día y abre una parada. Comprueba la atribución visible. Si falla el proveedor, **Volver al mapa sin conexión** debe recuperar el fondo local.

`node --test tests/atlas.test.cjs` comprueba el cambio de día, el encuadre al cruzar el antimeridiano, los puntos coincidentes y la cartografía de la demo. La suite HTTP comprueba además el alcance de las coordenadas y las ideas, las ediciones simultáneas y qué datos se incluyen en cada exportación.

Con Playwright y Chromium instalados, `go run ./cmd/webcheck street_map_browser.cjs` reproduce el ensayo de calles. Usa un viaje temporal y un proveedor simulado. Comprueba las cabeceras de las peticiones, los marcadores de ideas privadas por día, el acceso de un lector y la recuperación al fallar el proveedor. El flujo de CI instala y ejecuta esta prueba.

## Tareas y equipaje sin cobertura

1. En **Viaje → Preparativos**, Alex guarda un artículo de equipaje personal y una tarea compartida asignada a Sam. En el perfil de Sam, **Para mí** muestra la tarea. En el de Noa, **Todo el grupo** permite consultarla con permiso de lectura. El artículo personal aparece únicamente en el perfil de Alex y en sus exportaciones.
2. Alex descarga **Guardar copia → Descargar copia HTML**. Desconecta la red, abre la copia, marca los dos elementos y guarda los cambios en JSON. En otra sesión de Alex, cambia el nombre de la tarea en la web. Importa el archivo, revisa las dos marcas y confirma. El equipaje queda listo y la tarea conserva la versión editada. Repite la importación y comprueba que el equipaje mantiene su versión. La consulta pública y el ICS conservan el contenido anterior.

La suite HTTP comprueba permisos, reintentos, ediciones concurrentes, elementos retirados o hechos privados y la recuperación de una copia SQLite. Con Playwright y Chromium instalados, `go run ./cmd/webcheck offline_ideas_browser.cjs` recorre la edición de la copia HTML descargada en un navegador desconectado y el regreso a la aplicación.

## Corregir el punto de encuentro sin cobertura

1. Alex escribe la nota personal «Encuentro» con dos líneas de indicaciones. Noa, que tiene acceso de lectura al viaje, no debe verla. Alex selecciona **Solo personales** al descargar el HTML. En un navegador sin red, abre el archivo, corrige el muelle y pulsa **Guardar cambio de esta nota**.
2. En la web, Alex comparte la nota y corrige la puerta. Noa ya puede leerla. El enlace de lectura público y el ICS siguen mostrando solo el itinerario. En el ZIP de Alex, comprueba que **Solo compartidas** incluye la nota y **Solo personales** la omite.
3. Alex importa el archivo editado desde **Notas del viaje**. Comprueba que la revisión muestra la puerta que figura en el servidor, el muelle editado offline y la visibilidad actual. Cambia la puerta desde otra pestaña antes de guardar el texto revisado. Debe aparecer la nueva puerta y conservarse la redacción propuesta. Guarda el texto definitivo y vuelve a abrirlo desde el perfil de Noa. [Pruebas HTTP](../internal/domain) · [Recorrido móvil sin conexión](../tests/notes_browser.cjs)

## Repetir el viaje de Filipinas

1. Aprueba la reprogramación del vuelo a las 13:00. Añade un tren nocturno con salida el 7 de febrero y llegada el día 8, y guarda un localizador ficticio y un billete. Crea una tarea de grupo para el día 5, asígnala a Sam y márcala como hecha.
2. Duplica el viaje con inicio el 28 de febrero de 2028. Alex debe ser el único miembro. En **Por confirmar** deben aparecer el vuelo a las 13:00 y el tren del 29 de febrero al 1 de marzo. La tarea queda por hacer el día 27 y disponible para asignarla. Comprueba que el calendario descargado tiene cero eventos y que el nuevo viaje tiene cero billetes y costes.
3. Confirma el tren para Alex con su nuevo localizador y comparte el calendario. Debe aparecer un solo evento. El PDF y el localizador originales siguen accesibles para las personas autorizadas en el primer viaje.
4. Desde el viaje original, guarda una plantilla con la tarea compartida y un artículo personal sin fecha. En un tercer viaje, revisa las fechas y aplica la plantilla. Comprueba con otro perfil que solo ve la tarea compartida. Reabre la plantilla y comprueba que ya consta como aplicada. Elimínala y verifica que los dos preparativos siguen en el viaje. [Pruebas de permisos, fechas y concurrencia](../internal/domain) · [Recorrido en móvil](../tests/trip_copy_browser.cjs)

## Ideas editadas en modo avión

1. Como Alex, guarda una idea compartida para visitar un mercado. Pon «Entrada A» en la nota. Descarga el HTML con las ideas compartidas y las coordenadas. Abre el archivo en modo avión, cambia la nota a «Entrada B» y añade el punto del mercado. Guarda el archivo de cambios. En la misma copia crea una segunda idea personal y descarga su archivo.
2. En otra sesión de Alex, cambia el nombre del mercado y su nota a «Entrada C». Desde **Viaje → Ideas**, importa la primera edición. La revisión debe mostrar las dos notas y permitir elegir cuál conservar. El cambio de nombre se mantiene y las coordenadas se pueden aplicar. Si el viaje cambia otra vez mientras la revisión está abierta, debe pedir una nueva comparación.
3. Importa dos veces la idea nueva. Debe quedar una sola idea personal. Desde el perfil de Noa, descarga las ideas compartidas. Debe poder leer el mercado, sin controles de edición ni acceso a la idea personal. Repite la descarga sin seleccionar coordenadas y comprueba que el archivo omite el punto. [Pruebas HTTP](../internal/domain) · [Prueba móvil en modo avión](../tests/offline_ideas_browser.cjs)

## Cambio de horario del ferry sin cobertura

1. Como Alex, guarda el HTML del viaje de Filipinas con **Preparar cambios de horario en la copia HTML**. Abre la copia en modo avión y cambia el ferry Tagbilaran–Cebú del día 6. Propón salir a las 09:20 y llegar a las 08:10 del día 7. Si omites el nuevo día, el formulario debe pedirte que revises el fin del trayecto. Escribe el motivo y guarda el archivo.
2. Desde otra sesión, aprueba una salida a las 10:00. En **Cambios → Aplicar horario de una copia sin conexión**, abre el archivo y compara la salida original de las 09:50 con la vigente y la propuesta. Aprueba una segunda corrección a las 10:10 mientras está abierta la revisión. Al guardar, debe volver a mostrar la comparación con las 10:10.
3. Conserva la salida del viaje y propone la llegada del archivo. Reimpórtalo y comprueba que hay una sola propuesta pendiente. El calendario debe conservar la llegada original hasta la aprobación. Aprueba el cambio, comprueba que el mismo evento termina el día 7 y que el aviso llega a los viajeros afectados. Una nueva importación debe mostrar la propuesta aprobada. [Pruebas HTTP y de permisos](../internal/domain) · [Recorrido móvil en modo avión](../tests/offline_schedule_browser.cjs)

## Dos vuelos en un billete

1. En el viaje de ejemplo, añade un vuelo Manila–Cebú a las 08:00 para Alex y un segundo tramo Cebú–Dávao a las 15:00 para Sam. Adjunta un PDF al conjunto. Pon un localizador común y una nota privada distinta en cada tramo. Busca el localizador en **Reservas y billetes** y abre la vuelta desde la ida.
2. Entra como Sam. Debe poder abrir el PDF completo desde el segundo vuelo y leer solo la nota de ese tramo. Noa puede consultar ambos horarios. El enlace de lectura y el calendario compartido deben omitir las referencias y notas privadas.
3. Importa un correo de reprogramación con solo el localizador común y la nueva hora. Debe requerir revisión. Si el correo también identifica el vuelo anterior del segundo tramo, aprueba la propuesta. Comprueba que cambia un solo evento del calendario, que el aviso llega a Sam y que el billete original queda identificado como anterior al cambio en ambos tramos.
4. Como Alex, incluye los dos tramos en el HTML sin conexión y en el ZIP. El HTML debe contener un solo PDF y ambos registros del manifiesto del ZIP deben apuntar al mismo archivo. Duplica el itinerario y comprueba que los vuelos mantienen la agrupación y piden confirmar los nuevos billetes. [Pruebas HTTP](../internal/domain) · [Prueba móvil](../tests/multileg_browser.cjs) · [Retorno y restauración](https://github.com/Ulzuhan/trippanel/tree/v0.10.0/tests)

## Crucero de Cebú a Manila

1. En el viaje de Filipinas, crea un crucero de Cebú a Coron con salida el 8 de febrero a las 18:00 y llegada el día 10 a las 07:00. Asigna a Alex y Sam, escribe un camarote y adjunta un billete ficticio.
2. Añade la segunda etapa de Coron a Manila con salida el día 12 a las 17:30 y llegada el 13 a las 09:00. Asigna solo a Alex y escribe otro camarote. Comprueba el día de navegación del 9 y la estancia en puerto del 11 en la agenda de Alex.
3. Guarda las coordenadas del puerto de llegada. En la copia HTML con mapa, abre el día 11 sin conexión. Debe aparecer el puerto de Coron. Comprueba en el enlace público que hay dos eventos de calendario, que el segundo está vinculado al primero y que los camarotes permanecen privados.
4. Propón un retraso que sitúe la llegada a Coron después de la salida hacia Manila. Aprueba la propuesta y comprueba que el detalle muestra el solapamiento y el calendario conserva los identificadores. Abre el viaje como Sam para verificar los permisos de cada etapa. [Prueba de servidor](../internal/domain) · [Recorrido móvil y offline](../tests/cruise_browser.cjs)

## Coche de alquiler en Cebú

1. Añade un coche para Alex con recogida el 8 de febrero a las 09:00 en la terminal y devolución el 11 a las 11:00 en el puerto. Adjunta el bono. Guarda la ubicación del buzón de llaves en las instrucciones privadas de devolución. Entra como Noa y comprueba que puede ver las oficinas y las horas. Alex es quien puede consultar el bono y las instrucciones.
2. En **Viaje**, elige el día 9 para ver el coche durante el alquiler. Elige el 11 y abre el mapa para encontrar el puerto y la hora de devolución. Añade una actividad intermedia para Alex y Sam. Sam sigue necesitando transporte hasta la actividad. Comprueba las noches pendientes para ambos viajeros.
3. Propón devolver el coche a las 12:15 y aprueba el cambio. Comprueba en el calendario compartido que la reserva mantiene su UID y termina a la nueva hora. Con **Coche de alquiler** activo en los avisos de Alex, el ensayo SMTP comprueba la entrega de los recordatorios de recogida y devolución y la cancelación del aviso anterior a la prórroga.
4. Duplica el itinerario para otra semana. Abre el alquiler pendiente y comprueba las oficinas y las fechas desplazadas. El nuevo viaje necesita su propio bono. [Pruebas de reserva, importación y permisos](../internal/domain) · [Recorrido móvil](../tests/car_browser.cjs) · [Ensayo SMTP](../internal/domain)

En un viaje donde el alquiler sea la siguiente cita personal, abre **Cómo llegar** desde **Hoy** antes de la recogida y otra vez antes de la devolución. Comprueba el destino del enlace en ambas ocasiones. Si ubicas la oficina de devolución en el mapa, el enlace de esa cita debe usar sus coordenadas.

## Cena y actividad nocturna

1. Añade **Casa Lila** como restaurante para Alex. Introduce cuatro plazas y una dirección privada. Abre **Reservas y billetes**, filtra por restaurante y busca la dirección. Repite con Noa, que puede ver el nombre y la hora en el itinerario del grupo.
2. Añade una actividad de 23:15 a 01:00 del día siguiente. Sitúa el punto en el mapa, propón terminar a la 01:30 y aprueba el cambio. En **Viaje**, elige el segundo día y comprueba la hora de fin. En el calendario compartido, comprueba que el evento conserva su UID, aumenta su revisión y termina a la nueva hora.
3. Descarga el HTML compartido y el PDF personal con datos privados desde la cuenta de Alex. La dirección y las plazas solo deben aparecer en el PDF personal. Duplica el itinerario para otra semana y comprueba el nuevo horario en los tramos previstos. Los viajeros del segundo viaje aportarán sus propias confirmaciones.

[Pruebas HTTP y de exportación](../internal/domain) · [Recorrido móvil](../tests/visits_browser.cjs) · [Entrega de recordatorios](../internal/domain)

## Costes del viaje de Filipinas

1. En **Viaje → Costes del viaje → Personales**, Alex anota el ferry por `1250,25` PHP, lo vincula a la reserva y registra un reembolso de `-50,25` PHP. Comprueba que el total es 1.200,00 PHP.
2. En **Compartidos**, Alex añade dos costes de `0,10` y `0,20` EUR. Comprueba el total de 0,30 EUR. Abre la sesión de Noa con permiso de lectura. Noa debe ver esos costes y tener su lista personal vacía. Convierte el primero en personal desde la sesión de Alex. Noa debe ver un total de 0,20 EUR al volver a abrir **Compartidos**.
3. Descarga la copia HTML y el ZIP con la selección inicial. Comprueba que los costes quedan fuera. Repite con **Solo compartidos** y comprueba que aparece el segundo coste en euros. El reembolso en pesos y el primer coste en euros siguen siendo personales.

La suite HTTP también verifica monedas con cero, tres y cuatro decimales, importes grandes, reintentos y dos ediciones de la misma versión. El recorrido móvil reproduce el registro, los cambios de visibilidad y la descarga desde el navegador. [Pruebas HTTP](../internal/domain) · [Recorrido en Chromium](../tests/costs_browser.cjs)

## Acceso alojado e invitaciones

1. Abre `/demo` sin sesión, avanza hasta el aviso contradictorio y abre el PDF ficticio. La página debe mostrar el cambio a las 13:00 y el vuelo de Luz a las 15:40. Abre una URL privada de otro viaje en el mismo navegador y comprueba la denegación.
2. Crea un viaje con una cuenta autorizada. Invita a un lector, abre la invitación en un segundo perfil y acepta el acceso con Account. El lector debe poder consultar ese viaje. Comprueba que una cuenta ajena sigue sin verlo y que la invitación usada se ha consumido.
3. Entra desde otro dispositivo con la cuenta creadora y comprueba que recupera su viaje. Cierra la sesión del primer dispositivo y verifica de nuevo ambos. En la prueba de expiración, la API debe solicitar un acceso nuevo y el itinerario debe seguir disponible al volver con el mismo sujeto.
4. Repite el consentimiento con una cuenta sin el grupo de TripPanel. Debe recibir una denegación. Verifica por separado que un aviso firmado de cierre puede invalidar una sesión y suspende las credenciales de asistente acreditadas en ella. Al caducar la última sesión web, el MTA aplaza la entrega, pero los asistentes siguen conectados con su propia autorización.
5. Abre un billete privado en una segunda pestaña del mismo navegador. Cierra sesión en la primera. Ambas deben volver a la portada y el detalle del billete debe desaparecer. Comprueba que el otro dispositivo conserva su sesión.
6. En **Viaje**, deja una búsqueda a medias en **Reservas y billetes**. Si se corta la red, se conserva lo escrito. Con la sesión invalidada y la red disponible, la siguiente comprobación de la pestaña visible debe cerrar el diálogo y pedir acceso. Entra de nuevo y comprueba que recuperas **Viaje** en el mismo itinerario. Selecciona **Cambios** y recarga la página para verificar que también se conserva esa vista. [Prueba en dos perfiles de navegador](../tests/account_tabs.cjs)
7. Abre el enlace de un aviso en una pestaña que aún ejecuta la web candidata. Si el servidor vuelve a `v0.6.2`, `v0.6.1`, `v0.6.0`, `v0.5.0`, `v0.4.0`, `v0.3.0`, `v0.2.1` o `v0.2.0` antes de que entres con Account, el acceso debe llevarte a **Cambios** en el viaje del aviso. El ensayo usa el servidor y la página de retorno de cada versión publicada. [Comprueba el retorno en Chromium](../tests/account_rollback_browser.cjs)

La suite de identidad ensaya cookies, permisos, reintentos y rotación de claves con un emisor de pruebas. El ensayo de GoTrue recorre el consentimiento del emisor. El recorrido en Chromium entra además por el portal real de KaiCorp Account. Alex crea el viaje, una cuenta sin grupo intenta canjear la invitación y Noa todavía puede usarla como lectora. En otro perfil, Alex entra en el panel de Account y abre TripPanel mediante **Open**. El viaje debe abrirse directamente. Después de crear otro viaje, abre desde un perfil sin sesión el enlace de un aviso al primer viaje. Al entrar, comprueba que se abre **Cambios** en el viaje del aviso. Alex cierra la primera sesión y comprueba que la segunda sigue activa. Después de retirar su grupo, Alex recibe una denegación al intentar iniciar una sesión nueva. [Recorrido del navegador](../tests/account_portal_browser.cjs) [Pruebas HTTP](../internal/domain/identity_fixture_test.go) · [Cómo repetir el ensayo](autoalojamiento.md)

### Asistentes acreditados con Account

Crea una credencial desde **Asistentes**. Account pide confirmar el acceso y devuelve a la pantalla de inicio, que muestra el token una sola vez. Otra cuenta no puede recogerlo. Pasados 15 minutos, la siguiente llamada renueva la autorización y sigue funcionando aunque cierres la sesión web. Retira el grupo de TripPanel a la cuenta de prueba: la siguiente renovación suspende la credencial, que aparece como **Suspendida**, y cierra esa sesión en Account. Si Account no responde, la llamada falla y la credencial se conserva. Revocar una credencial o borrar su viaje cierra solo su sesión en Account. [Pruebas HTTP](../internal/domain/identity_fixture_test.go) · [GoTrue real](../cmd/accountcheck/main.go) · [Recorrido con el portal](../tests/account_calendar_mail.cjs)

### Aprobar desde otro dispositivo un correo sobre un vuelo importado

Con Alex identificado en dos dispositivos y Noa invitada como lectora, importa el vuelo ficticio TP204 desde el calendario de TripIt. Confirma la reserva para Alex y abre el calendario compartido. En Manila, el vuelo sale a las 15:40. Entrega por MCP el correo que lo cambia al TP202 de las 13:00. Comprueba que Noa puede consultar el horario confirmado y que solo Alex puede abrir el correo original.

Aprueba el cambio desde **Cambios** en el segundo dispositivo de Alex. El calendario debe conservar el identificador del evento y mostrar las 05:00 UTC, equivalentes a las 13:00 de Manila. Al reenviar el mismo mensaje por MCP debe permanecer un solo recibo. Con el billete abierto en otra pestaña del primer dispositivo, cierra sesión y comprueba que desaparece de ambas. Alex debe seguir teniendo acceso desde el segundo dispositivo y Noa desde su cuenta. [Recorrido de correo y calendario](../tests/account_calendar_mail.cjs) · [Recorrido con Account](../tests/account_portal_browser.cjs)

## Huecos y avisos personales

1. Añade a Alex un vuelo de regreso el 10 de febrero en el ejemplo. La estancia del día 6 solo tiene entrada. En **Viaje → Para mí**, comprueba que el tramo de noches por revisar empieza el día 7 y acaba con la salida del día 10. Pulsa **Añadir estancia** y verifica los valores del formulario. Repite en un viaje limpio y propón como fecha de salida el día 10 desde la reserva existente. El hueco desaparece tras la aprobación.
2. Crea dos pasajeros en un vuelo nocturno, una estancia para uno y dos traslados sucesivos para ese mismo pasajero. Comprueba que el vuelo cubre la noche a bordo y que al segundo pasajero le siguen faltando el hotel y el enlace. Aplaza el segundo traslado hasta después del cierre de equipaje y comprueba de nuevo la agenda.
3. Con un buzón SMTP de laboratorio, activa avisos para Alex, Sam, Luz y Noa. Introduce cada código desde el perfil que lo solicitó. Procesa los cuatro mensajes ficticios, con dos aprobaciones de `m03`, y deja trabajar a dos procesos de entrega. Debe salir un correo de cambio para Alex y otro para Sam. Luz y Noa conservan sus itinerarios. Rai carece de suscripción. Revisa el destinatario, el asunto y el cuerpo de cada mensaje.
4. Selecciona recordatorios de vuelo con una hora de antelación. El ensayo adelanta el reloj hasta las 11:15 de Manila. Llegará el aviso para el nuevo cierre de equipaje de las 12:15. Comprueba el rechazo temporal, la pérdida de confirmación después de aceptar el mensaje y la desactivación antes de que el servidor reciba el contenido.
5. Restaura una copia con suscripciones activas. Los miembros recuperan el viaje y ven los canales externos desactivados. Para reactivarlos, verifica de nuevo la dirección de correo y da de alta el navegador.

Para comprobar la entrega con un servidor SMTP local y SQLite temporal, ejecuta `go test ./internal/domain -run TestSMTPConsentAndDelivery -v`. [Pruebas de entrega](../internal/domain/mail_test.go)

### Avisos en el móvil

1. En el ejemplo de Filipinas, activa los cambios para Alex, Sam y Luz desde sus propios perfiles. Aprueba `m03`. Debe haber una entrega para Alex y otra para Sam. El vuelo de Luz conserva su horario. Comprueba que lo visible en la notificación se limita a un título y un mensaje genéricos.
2. Selecciona los vuelos con una hora de antelación. Quita esa categoría mientras se establece la conexión con el proveedor y comprueba que el mensaje pendiente se cancela. Repite con la categoría activa y comprueba que el recordatorio abre **Hoy**.
3. Simula un rechazo temporal, una suscripción caducada, una respuesta perdida y la caducidad de la sesión de ese dispositivo mientras otro sigue conectado. Restaura la base y comprueba que las suscripciones y los mensajes pendientes están vacíos.
4. Repite el alta, los filtros y la baja en Chromium. Entrega un evento de cambio al service worker y comprueba la notificación y el destino **Cambios**. La prueba usa el servicio del navegador para mostrar el aviso y sustituye el alta ante el proveedor externo. [Pruebas de entrega](../internal/domain/mail_test.go) · [Recorrido web](../tests/push_browser.cjs)

En un iPhone, instala TripPanel desde Safari, abre el icono y entra en un viaje privado. Activa los avisos y responde a la solicitud de iOS. Si el dispositivo no confirma la suscripción, el formulario debe explicar qué revisar y conservar tus opciones para reintentar. Comprueba también que el viaje vuelve al cerrar y reabrir la app con sesión y desaparece al repetirlo después de **Cerrar sesión**. [Instalar TripPanel y activar los avisos](../README.md#avisos-en-este-dispositivo)

El 4 de diciembre de 2026, un iPhone 17 simulado con iOS 26.5 mostró la solicitud de permiso y recuperó el viaje de una cuenta OIDC de ensayo. Al pulsar **Permitir**, el simulador devolvió un error de suscripción. La candidata mostró el mensaje de alta sin confirmar en español y permitió reintentar. En Chromium, el ensayo comprobó el permiso bloqueado y el reintento con éxito, con una sola alta enviada al servidor. La recepción y la apertura de una notificación en un iPhone físico siguen pendientes de comprobación.

## Historial personal de vuelos

1. Crea dos viajes reales ficticios con salidas pasadas. En el primero, asigna a Alex y Luz al vuelo de ida y solo a Luz al de vuelta. Invita a Luz como lectora. Añade un vuelo solo para Alex en el segundo viaje. Repite el alta multitrayecto con el mismo identificador de operación y duplica el primer viaje dejando sus planes pendientes.
2. Abre **Mis vuelos** con cada perfil. Alex debe ver dos tramos y Luz los dos de su billete. Alex marca **Volé** en sus dos tramos y Luz marca **No viajé** en la ida. Los resultados deben mantenerse separados. El viaje de ejemplo, una copia pendiente y una reserva futura quedan fuera del historial.
3. Asigna coordenadas a los extremos de una de las reservas de Alex. Verifica que la cobertura indica uno de dos tramos y que dos llegadas al mismo destino suman un destino. Filtra por año y estado. Abre una reserva de otro viaje y vuelve a los mismos resultados.
4. Propón una hora nueva. La marca se conserva hasta la aprobación. Después, el vuelo pasa a **Por confirmar** hasta que el viajero revise la nueva hora. Repite dos envíos desde la misma versión y restaura una copia. Comprueba que el historial conserva una sola marca por persona y tramo. [Pruebas del servidor](../internal/domain/booking_test.go) · [Recorrido móvil](../tests/flight_history_browser.cjs)

## Pases personales del operador

1. Asigna un ferry a Sam y a Noa, lectora del viaje. Cada uno guarda el mismo pase de prueba. Abre ambos desde sus sesiones y compara los bytes con el original. Alex creó la reserva y queda fuera de su lista de viajeros. Comprueba que Alex carece de acceso a las dos carteras.
2. Noa guarda además un enlace de Google Wallet. Sam debe seguir viendo únicamente su archivo de Apple. Comprueba el itinerario, el enlace de lectura, el calendario público y las exportaciones HTML y ZIP. Ninguno debe incluir el enlace ni el pase.
3. Quita el archivo de Noa y descarga el de Sam. Quita después el de Sam y verifica que SQLite ha liberado el contenido. Un reintento antiguo debe indicar conflicto. Comprueba que una firma o un recurso modificado se rechazan antes de guardar el pase.
4. En móvil, abre la reserva desde **Reservas y billetes**, guarda y descarga el pase, cancela una retirada y confirma otra. Comprueba que la página contacta con Google al pulsar **Abrir en Google Wallet**. La prueba usa un destino simulado y un certificado de pruebas. La aceptación del operador en una cartera física requiere un pase válido en un teléfono compatible. [Pruebas de permisos](../internal/domain/booking_test.go) · [Recorrido en Chromium](../tests/wallet_browser.cjs)
5. Guarda en un vuelo de Cebú a Manila el pase ficticio del 6 de febrero con salida prevista a las 23:40 y actualizada a las 00:25 del día 7. Pulsa **Consultar datos de embarque**. Deben aparecer el vuelo 5J572, la puerta F12, el estado «Delayed» del archivo y una variación de +45 min. Comprueba que el teléfono solo contacta con TripPanel y que la sesión de otro viajero, el calendario y la copia del viaje carecen de esos datos.
6. Comprueba la advertencia con un pase de otro día o aeropuerto, el mensaje de un pase anulado y la lectura de un pase antiguo sin campos estructurados. El retorno y la restauración deben recuperar los datos de embarque y el último horario aprobado por el grupo. El ensayo en contenedor consulta las tres carteras que comparten el mismo archivo de más de 1 MiB. [Pase sintético](../fixtures) · [Ensayo de restauración](https://github.com/Ulzuhan/trippanel/tree/v0.10.0/tests) · [Prueba en contenedor](../cmd/imagecheck/main.go)

## Importar desde una carpeta personal

1. Prepara un viaje con propietario, colaborador y lector. En el proveedor coloca dos confirmaciones en una carpeta y otro mensaje en la bandeja principal. Marca una confirmación como leída.
2. El propietario abre **Cambios → Abrir bandeja → Carpeta de correo**, introduce sus credenciales de prueba y elige la carpeta del viaje. Pulsa **Leer ahora** dos veces. Debe ver dos recibos. Comprueba en el proveedor que los tres mensajes y sus marcas siguen intactos y que el colaborador ve su propia bandeja vacía.
3. Interrumpe la segunda descarga de otro lote. Al volver, TripPanel debe retomar el último UID confirmado. Cambiar UIDVALIDITY, reenviar la misma confirmación o cambiar de versión durante la importación debe conservar una sola copia del recibo por persona.
4. Activa la lectura automática, deja caducar la sesión de Account y comprueba que el proveedor deja de recibir conexiones. Renueva la sesión, repite y desconecta mientras entra un correo. Los recibos anteriores siguen accesibles y el mensaje en curso queda sin incorporar.
5. Restaura una copia. Comprueba que puedes abrir los recibos y que el usuario debe conectar la carpeta de nuevo. La CI reproduce el protocolo con fallos controlados, el recorrido móvil en Chromium y una entrega contra Dovecot con TLS.
