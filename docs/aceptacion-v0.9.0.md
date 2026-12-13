# TripPanel 0.9.0 · Viajar con el billete correcto

Validación del 13 de diciembre de 2026. Parte de [v0.8.0](https://github.com/Ulzuhan/trippanel/tree/v0.8.0), commit `9a8c9f0`. Continúa la [auditoría de los 30 recorridos](aceptacion-ux-recorridos.md). Los datos utilizados son ficticios.

## Objetivo de producto

Una persona que llega al aeropuerto debe poder abrir su billete desde **Hoy** en una o dos pulsaciones, saber cuánto falta para el cierre y distinguir una tarjeta antigua de la vigente. Si cambia el plan, el grupo tiene que poder identificar el tramo, las personas afectadas, la fuente y el siguiente paso. Si se pierde la cobertura, debe poder consultar la copia guardada con antelación.

El grupo comparte horarios. Los datos de acceso, los originales y los adjuntos personales conservan sus propios permisos. Los cambios y cancelaciones afectan exclusivamente a la agenda de TripPanel. Se conserva el historial para poder reconstruir las decisiones del grupo.

## Resultado local

- Pasaron 253 pruebas de Python y 15 de Node. Se comprobaron también la sintaxis de los scripts, la estructura de la CI y los enlaces locales de esta matriz.
- Se completaron los 36 recorridos de Chromium. WebKit cubrió el viaje de aceptación, Hoy, modo aeropuerto, documentos, correcciones y cancelaciones, consentimiento OAuth y rutas sin motor. Safari se utilizó en macOS.
- Se completaron 72 comprobaciones con axe-core 4.14.0 en Chromium y otras 72 de ajuste de texto en WebKit sin fallos detectados. El control de traducción encontró las 1.114 cadenas de la interfaz y los 537 mensajes de servidor que analiza. La guía específica de Filipinas y la descripción de las herramientas MCP se mantienen en español.
- Se comprobaron el cierre de Account entre pestañas y el acceso a Cambios tras volver a 0.8.0, con un proveedor de identidad de prueba. El ensayo de datos siguió la secuencia 0.8.0 → 0.9.0 → 0.8.0 → 0.9.0 y verificó también una restauración independiente.

## Matriz de aceptación

| Prioridad y situación | Resultado comprobado en local | Evidencia reproducible |
| --- | --- | --- |
| P0 · Buscar el billete con prisa | El próximo billete se abre desde la tarjeta de Hoy. Para otro tramo, **Modo aeropuerto → documento**. La descarga coincide byte a byte con el original. Se conserva el modo al recargar y se puede volver con Atrás. | [Aeropuerto](../tests/airport_browser.cjs) |
| P0 · Evitar un billete obsoleto | Tras cambiar de T4 a T5, la tarjeta nueva aparece antes del original. Los documentos anteriores al cambio se identifican en pantalla, en el selector y en la carpeta descargada. | [Aeropuerto y copia](../tests/airport_browser.cjs) |
| P0 · Compartir un ferry con billetes individuales | Dos PDF privados y una imagen común. Cada viajero solo recibe los documentos permitidos. Un enlace copiado, un identificador ajeno y una descarga con selección mixta se rechazan. Se comprueban también lector, aportante y revisor. | [Permisos de adjuntos](../tests/test_booking_documents.py) · [Gestión móvil](../tests/booking_documents_browser.cjs) |
| P0 · Sustituir sin duplicar | PDF, PNG y JPEG de hasta 4 MiB y 24 MP por imagen. Hasta 10 documentos adicionales por persona y tramo. Se conserva el original común de un viaje de varios tramos. Una respuesta perdida se puede reintentar con la misma solicitud. Se rechaza una versión desfasada. | [API y MCP](../tests/test_booking_documents.py) |
| P0 · Corregir o retirar un tramo | Se propone con motivo y versión, se comparan valores y se aprueba o rechaza. Cancelar exige otra confirmación del tramo. Se conserva el historial y el original queda fuera de las descargas del tramo cancelado. Las demás etapas permanecen disponibles. | [Revisión y concurrencia](../tests/test_reservation_review.py) · [Diálogos](../tests/reservation_review_browser.cjs) |
| P0 · Evitar que reaparezca una cancelación | El tramo desaparece de la agenda activa, el mapa, los recordatorios, el calendario, el enlace público, MCP y las copias nuevas. Reimportar el mismo aviso conserva la decisión. Se prueba la vuelta a 0.8.0 y la posterior recuperación. | [Retorno con datos existentes](../tests/reservation_rollback.py) · [Compatibilidad](reversion-reservas.md) |
| P0 · Salida pasada medianoche | Salida a las 00:15, cierre la víspera a las 23:25 y llegada del ferry a las 23:40. Se indican **15 min de retraso**. Se prueban cambio de día, zona, horario de verano, hora ambigua o inexistente, ICS, importación, copia y avisos. | [Relojes](../tests/test_itinerary_clocks.py) · [Calendarios](../tests/migration_browser.cjs) |
| P0 · Perder la cobertura | El HTML y el ZIP incluyen fecha, zona, selección y aviso de actualización manual. En el ZIP se comprueban las rutas relativas, los bytes y la agenda con scripts desactivados. Las instrucciones privadas de recogida y devolución requieren selección expresa y permiso. | [Copia local](../tests/airport_browser.cjs) · [Privacidad del coche](../tests/test_trip.py) · [Conflictos al sincronizar](../tests/offline_schedule_browser.cjs) |
| P1 · Estancia sin hora | Se conserva la fecha con **Hora pendiente**, sin recordatorio artificial. El calendario usa un evento de día completo. Se prueba confirmar una medianoche real y volver a dejar la hora pendiente. | [Horarios](../tests/test_itinerary_clocks.py) |
| P1 · Valorar el riesgo de conexión | La comparación distingue retraso confirmado, margen cero, intervalo de traslado arriesgado y duración desconocida. Identifica viajeros, fuente de la estimación y agrupación de los tramos. Se pide comprobar la protección con el operador. Por resolver conserva los huecos de alojamiento y traslado. | [Hoy y conexiones](../tests/today_offline_browser.cjs) · [Avisos](../tests/test_planning_alerts.py) |
| P1 · Reconciliar fuentes privadas | Una posible coincidencia en un alta de un tramo pide comparar antes de guardar ambas. Se distinguen números de vuelo o de tren diferentes. La bandeja conserva mensajes, estados y fechas. Un recuento explícito distinto de la asignación dispara una advertencia. | [Reimportación y permisos](../tests/test_reservation_review.py) · [Comparación del correo](../tests/mail_schedule_browser.cjs) |
| P1 · Conectar dos asistentes | Cada titular consiente para un viaje. El cliente lector carece de aportación. Se prueban devolución exacta, PKCE S256, código de un uso, caducidad, reducción de rol, revocación independiente y restauración. El SDK de Python descubre el servicio y lee el viaje autorizado. | [Account simulado](../tests/test_mcp_oauth.py) · [Consentimiento móvil](../tests/mcp_oauth_browser.cjs) · [SDK oficial](../tests/mcp_client_smoke.py) |
| P1 · Llegar por primera vez | Se crea el viaje desde la portada y se importa el primer PDF desde Hoy. Se conserva el alta manual. Se prueban las dos lenguas a 320 px con latencia añadida y un fallo de sesión seguido de reintento. | [Primera reserva](../tests/airport_browser.cjs) · [Aceptación con cinco perfiles](../tests/acceptance_browser.cjs) |
| P1 · Acceso con teclado y texto grande | 12 vistas × 3 anchos × 2 idiomas. En Chromium se comprueban reglas automáticas, desbordamiento y foco tapado por la navegación. En WebKit se duplica el tamaño calculado del texto y se comprueban diálogos y controles. | [Matriz de accesibilidad](../tests/accessibility_browser.cjs) |

## Lo que cambió tras la revisión cruzada

- **Primer uso.** El viaje vacío ofrece importar la primera reserva. Se ha eliminado el acceso redundante a Viaje en Hoy. La ayuda señala dónde se encuentran ahora la importación, los lotes, la copia y las integraciones.
- **Uso con una mano.** El modo aeropuerto concentra el siguiente tramo, los demás billetes disponibles y la preparación de una copia. El número de servicio, la terminal, el muelle o el andén aparecen si figuran en la reserva. La selección de un documento abre el visor del dispositivo.
- **Pérdida de red.** La revisión descubrió que traducir el error de conexión ocultaba la alternativa de calcular una ruta en línea recta. Se conserva el tipo de error. En el arranque se ofrece reintentar. Una conexión perdida durante la escritura se prueba por separado de una lectura fallida.
- **Reservas similares.** Se encontraron dos vuelos con el mismo trayecto y distintos números. La comparación conserva ambas reservas. Los asistentes sin acceso a referencias privadas no pueden usarlas para comprobar si un localizador existe.
- **Continuidad del viaje.** Al ensayar el retorno se detectó que 0.8.0 trataría una cancelación como activa. La vista compatible expone solo las filas activas y permite altas y ediciones en esa versión. TripPanel 0.9.0 conserva la información archivada.
- **Accesibilidad.** La marca decorativa «tp» interfería con el nombre accesible del enlace a TripPanel. Se corrigió y se repitió la matriz. El análisis automático es parcial. Queda comprobar la experiencia auditiva.
- **Segunda revisión visual.** El texto ampliado dejaba sin ancho el tramo de Hoy. En diálogos pequeños la cabecera ocultaba los errores. La comparación de horarios podía separar cada valor de su columna y el contador de Cambios salía de la pantalla. Se verificó el ajuste en ambos idiomas, incluidos 320 px con texto al 200 %. El contador forma parte del botón y cambiar de pestaña vuelve al principio. El selector de tipo mide como mínimo 44 px de alto en las pruebas de Chromium y WebKit.
- **Cambios simultáneos.** Una propuesta antigua seguía contando después de aprobar otra sobre la misma versión. Ahora se cierra, se conserva en el historial y la bandeja refleja el estado. Se comprueba la reparación de datos anteriores, la reimportación y la consulta desde MCP con permiso de lectura.

## Consulta de archivos en simuladores

- **Android 15, Pixel 7 emulado.** Se transfirió el ZIP por ADB, se activó el modo avión y se comprobó que no había red predeterminada, wifi ni datos. Tras extraerlo se verificaron las huellas del HTML, el PDF y el PNG. El visor HTML enviaba una ruta relativa a Mensajes. La corrección muestra el nombre de archivo y la carpeta cuando el visor no permite acceder a los adjuntos directamente. Al repetir la prueba, ninguna de las dos rutas abrió otra aplicación. Ambos archivos se leyeron desde la carpeta `adjuntos`.
- **iOS 26.5, iPhone 17 simulado.** Se copió el ZIP ficticio al almacenamiento local de Archivos. Se comprobó la extracción, la fecha, la zona, la agenda, las rutas de ambos adjuntos y la apertura del PDF y el PNG en Vista Previa. La red del Mac siguió disponible.
- Estas comprobaciones empiezan con el ZIP transferido al dispositivo. Quedan por verificar la descarga desde el navegador del teléfono y el modo avión en equipos físicos. Los dos archivos de muestra comprueban el acceso al documento. Las horas del PDF ficticio y las de la agenda de prueba son independientes.

## Mediciones

Mac con servidor local, bases temporales y relojes controlados. La prueba de aeropuerto añade 150 ms a cada petición de la API desde la página. Se mide hasta que aparece la acción de crear un viaje y, ya en Hoy, desde la pulsación de Modo aeropuerto hasta el enlace del segundo billete. Los tiempos son muestras de una ejecución por idioma. El segundo paso comprueba la respuesta del documento y su contenido, sin medir el arranque del visor del sistema.

| Motor a 320 px | Idioma | Portada | Modo aeropuerto | Desde Hoy al PDF de otro tramo |
| --- | --- | ---: | ---: | ---: |
| Chromium | ES | 263 ms | 58 ms | 2 pulsaciones |
| Chromium | EN | 210 ms | 50 ms | 2 pulsaciones |
| WebKit | ES | 331 ms | 32 ms | 2 pulsaciones |
| WebKit | EN | 217 ms | 24 ms | 2 pulsaciones |

En el [viaje de aceptación](prueba-de-aceptacion.md) de cinco perfiles, el PDF de ferry exigió 7 acciones. El vuelo manual requirió 11, el traslado 7 y la estancia 7. Antes del ajuste de fecha eran 12, 8 y 8. Cuando el viaje aún no ha empezado, el alta manual propone el día de inicio. La selección explícita de la agenda tiene prioridad y una importación conserva la fecha del documento. Se cuenta cada campo, selección o pulsación. Buscar por localizador requirió 3 acciones. El recorrido de abrir el HTML guardado, guardar el PDF y abrirlo en el visor también requirió 3. El límite de dos pulsaciones se aplica desde **Hoy** con el viaje abierto. Estos tiempos y recuentos corresponden a automatización.

En una prueba repetida de arranque se perdió una petición de script en 25 sesiones nuevas. Se amplió la cola del servidor HTTP y se evitaron transacciones SQLite para archivos públicos. En la repetición, 50 de 50 sesiones abrieron el ejemplo. Es un ensayo local, sin garantía de disponibilidad en producción.

En Safari para macOS se abrió el PDF ficticio `DOC-VUELO-73` del vuelo TPF204 desde Hoy en dos pulsaciones. También se verificaron el resumen de errores de un alta incompleta, el salto al origen y la devolución de foco al cerrar con Escape.

## Cómo repetir las comprobaciones

Desde la raíz de TripPanel, con las dependencias del servidor que instala la [CI](../.github/workflows/ci.yml), Node y las herramientas de PDF y OCR, usa una carpeta temporal para las dependencias de navegador. Los recorridos crean su propia base de datos.

```sh
lab=$(mktemp -d)
npm install --prefix "$lab" --ignore-scripts --no-audit --no-fund playwright@1.63.0 axe-core@4.14.0
"$lab/node_modules/.bin/playwright" install chromium webkit
export NODE_PATH="$lab/node_modules"
python3 -m unittest discover -s tests -v
node --test tests/atlas.test.cjs tests/day_route.test.cjs tests/i18n.test.cjs
python3 tests/web_browser.py
python3 tests/web_browser.py accessibility_browser.cjs
TRIPPANEL_BROWSER=webkit TRIPPANEL_AIRPORT_BROWSER=webkit TRIPPANEL_REVIEW_BROWSER=webkit TRIPPANEL_TODAY_BROWSER=webkit \
  python3 tests/web_browser.py airport_browser.cjs booking_documents_browser.cjs reservation_review_browser.cjs mcp_oauth_browser.cjs today_offline_browser.cjs
python3 tests/with_local_account.py node tests/account_tabs.cjs
uv run --python 3.12 --with mcp==1.30.0 tests/mcp_client_smoke.py
```

En macOS, `TRIPPANEL_ACCEPTANCE_BROWSER=webkit python3 tests/web_browser.py acceptance_browser.cjs` comprueba además el visor de PDF. Para verificar el cambio de versión, sigue el [ensayo de reversión](reversion-reservas.md#ensayo-reproducible-con-datos-ficticios).

## Alcance técnico y límites

- [#20](https://github.com/Ulzuhan/trippanel/issues/20) conserva los enlaces privados existentes, incorpora correcciones, cancelaciones y documentos por viajero. El alta de miembros sigue en la web. La detección de coincidencias es deliberadamente conservadora y pide intervención ante dudas.
- [#21](https://github.com/Ulzuhan/trippanel/issues/21) cubre el impacto de las modificaciones, la bandeja, la autorización y la copia. Los recuentos se contrastan cuando el mensaje incluye una línea explícita, por ejemplo `Guests: 2`. La aplicación no infiere la identidad de los ocupantes. Para OAuth hay que registrar el cliente mediante [TRIPPANEL_MCP_CLIENTS](../README.md#acceso-por-oauth-a-un-viaje). La concesión dura una hora. Solo se ha comprobado el cliente del ensayo y el SDK indicado.
- [#38](https://github.com/Ulzuhan/trippanel/issues/38) actualiza Playwright a 1.63.0, el SDK MCP a 1.30.0 y Trivy a 0.77.0 en CI. El ensayo aislado de MCP 2.3.0 encontró un cambio incompatible en el proveedor OAuth para HTTPX. El salto de versión mayor sigue pendiente. La ejecución de Trivy sobre la imagen Linux y la CI remota quedan fuera de esta comprobación local.
- El ZIP conserva los archivos descargados aunque cambien los permisos. El dispositivo debe guardarlos localmente y el viajero debe sustituir su copia después de cada cambio. Si el visor bloquea los enlaces de archivo, se abre el PDF o la imagen en la ruta indicada. El contenido dinámico depende de JavaScript.
- La versión y la imagen de retorno están en [VERSION](../VERSION) y [release/rollback-image](../release/rollback-image). El cierre de equipaje de la víspera queda oculto en 0.8.0 para evitar recordatorios en el día equivocado. Esa versión tampoco ofrece los adjuntos nuevos ni la autorización OAuth. Se conserva la política de promoción automática.

## Pruebas externas pendientes

### iPhone y Android físicos

1. Preparar dos perfiles con el mismo ferry, un PDF por persona y un PNG compartido con un QR ficticio. Añadir un vuelo para el día siguiente con cierre de equipaje la víspera y una recogida con instrucciones. Registrar dispositivo, sistema, navegador e idioma.
2. Desde Hoy abrir el billete propio y luego el de otro tramo. Registrar pulsaciones y cualquier apertura del visor que requiera un paso adicional. Guardar la agenda y los billetes en ZIP. Seleccionar solo el PDF propio y el QR. Repetir con las instrucciones activadas.
3. En Archivos de iOS o en el gestor de Android, extraer en almacenamiento local. Cerrar el navegador, activar modo avión y comprobar que el wifi sigue apagado. Abrir `viaje.html` o `trip.html`, comprobar la hora y la zona de la copia y abrir el PDF y la imagen. Comprobar que faltan el billete ajeno y las instrucciones sin seleccionar.
4. Si el visor bloquea los scripts, registrar qué queda visible y comprobar la apertura manual desde `adjuntos`. Anotar esa limitación aunque se consiga leer el billete. Volver a conectar, cambiar el horario, sustituir un archivo y descargar de nuevo. Distinguir las dos copias y eliminar las de prueba.

### VoiceOver

Con Safari y VoiceOver activos, recorrer en español e inglés el alta incompleta, el contador de Cambios y un lote mixto. Escuchar si el resumen da acceso al campo inválido, si se anuncia una sola vez la cantidad de cambios y si el lote comunica avance, pausa, reintento y fin. Cerrar con Escape y comprobar la posición del foco. Registrar frase escuchada, idioma, control y resultado. Se comprobó el teclado y el árbol accesible en local. Falta una sesión de escucha verificable.

### Primer uso con personas nuevas

Proponer a cinco personas que no conozcan TripPanel crear un viaje, añadir una estancia sin hora, importar el [ferry](../fixtures/billete-ferry.pdf), elegir un billete individual, revisar una reprogramación y localizar la copia sin red. Darles el objetivo y los archivos, sin explicar la interfaz. Registrar por tarea tiempo, pulsaciones, retrocesos, peticiones de ayuda y resultado. Detener la prueba si alguien abre un documento ajeno o interpreta que TripPanel ha cancelado la reserva con el proveedor. Repetir tras corregir los puntos de bloqueo. Aún no hay resultados de participantes reales.

#### Guion para la persona participante

Usa datos inventados. Puedes parar en cualquier momento. Trabaja sin indicaciones del observador. Si no sabes cómo continuar, dilo.

| ES | EN |
| --- | --- |
| Organiza un viaje a Cebú y anota que la hora de llegada al hotel aún está por confirmar. | Plan a trip to Cebu. You don't know when you will arrive at the hotel yet. |
| Añade el viaje del PDF del ferry. Encuentra tu billete para embarcar y explica cómo sabes que es el tuyo. | Add the crossing from the ferry PDF. Find your ticket for boarding and explain how you know it is yours. |
| Han cambiado la salida. Averigua a quién afecta y qué pasará si aceptas el cambio. | The departure has changed. Find out who is affected and what will happen if you accept the change. |
| Prepara el viaje para una zona sin cobertura. Sin conexión, enseña el billete e indica de cuándo es la información. | Get ready for a place with no reception. Go offline, show your ticket and tell us when the information was saved. |

El observador anota un código anónimo, idioma, dispositivo, tarea, resultado, tiempo, pulsaciones, retrocesos, ayuda y frase de confusión. No se necesitan nombres, grabaciones ni documentos personales.
