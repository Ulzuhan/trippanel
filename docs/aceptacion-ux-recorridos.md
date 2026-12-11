# Aceptación del rediseño de TripPanel

La auditoría del 11 de diciembre de 2026 define el alcance de los 30 hallazgos. Esta tabla registra cambios y verificaciones de la rama `ux/recorridos-de-viaje`, iniciada desde `1b6deb7`.

| ID | Estado | Evidencia o trabajo pendiente |
|---|---|---|
| UX-01 | Verificado | Hoy usa la fecha local y Viaje etiqueta el inicio. La prueba de Hoy emplea una fecha de inicio distinta y relojes simulados. |
| UX-02 | Verificado | La tarjeta distingue el hito, la salida y la llegada. Safari mostró el billete como acción principal y Chromium verificó el caso sin adjunto. |
| UX-03 | Verificado | Chromium y WebKit comprobaron que un alojamiento terminado sale de Hoy, que solo aparece el último cambio de hora efectivo y que la agenda del día precede a los avisos. |
| UX-04 | Verificado en local | Cabecera de una fila con menú y selector en Safari a 320 y 390 px. Account superó la prueba de dos pestañas con identidad ficticia, cierre de sesión y recuperación de vista. |
| UX-05 | Verificado | Mis viajes es una vista propia con enlaces, fecha de inicio, zona y rol. Safari abrió el listado desde el logotipo. Chromium cubre vacío, un viaje y varios con un título largo. |
| UX-06 | Verificado | Modos y alcance de Agenda anuncian la opción activa. Las regresiones de preparativos, votación y agenda verificaron filtros y vista de grupo. |
| UX-07 | Verificado | Mapa móvil bajo demanda, paradas sin coordenadas agrupadas y rutas junto al mapa. Se comprueban filtro, escalas de crucero y caída del proveedor en Chromium y WebKit. |
| UX-08 | Verificado | Safari conserva el origen al alternar Vuelo → Ferry → Vuelo. Chromium prueba terminales, cambios en el segundo tramo y correcciones en revisión. |
| UX-09 | Verificado | Safari a 320 px mostró alta, importación, opciones y validación. Chromium recorrió los tipos, los campos opcionales y el día propuesto. |
| UX-10 | Verificado | La conversión previsualiza la fecha de agenda, cruza medianoche entre Madrid y Manila y avisa de horas inexistentes o dobles. El modelo de agenda usa una sola zona. Para cierres de equipaje en otro día se indica cómo registrarlos por separado. |
| UX-11 | Verificado | Safari devuelve el foco a Añadir reserva tras volver desde Importar y pulsar Esc. Chromium conserva el buscador desde otro tramo, y las correcciones al cerrar y volver a la revisión. |
| UX-12 | Verificado | PDF e imagen, ICS y CSV, EML y lotes comparten entrada. El horario de copia sin conexión tiene su propia acción. Probados alta, lotes, reimportación y conflicto. |
| UX-13 | Verificado | Los documentos y horarios abren la ficha antes del historial y acciones secundarias. Chromium verificó billetes, itinerarios de varios tramos y detalle en dos idiomas. |
| UX-14 | Verificado | Safari abrió Reservas y billetes desde Agenda y expuso trayecto y fecha en las acciones. Chromium comprobó perfiles, tipos, búsqueda y retorno al resultado. |
| UX-15 | Verificado | Ruta junto al mapa, notas y costes en Preparación, preferencias en su desplegable y duplicación en Datos del viaje. Probados mapa, plantillas, costes y asistentes. |
| UX-16 | Verificado | Las coordenadas y recuperación de Ideas se muestran bajo demanda. Preparativos separa visibilidad y responsable, mantiene plantillas e importa cambios de la copia HTML. |
| UX-17 | Verificado | Los días de Agenda dan acceso a sus notas. La prueba de servidor comprobó ese filtro en tres roles. Costes separa Grupo y Solo tú, formatea la vista previa y permite registrar un reembolso. |
| UX-18 | Verificado | Cambios separa propuestas, importaciones pendientes, avisos e historial confirmado. Chromium y WebKit comprobaron propuestas en dos reservas; Safari recorrió la vista vacía en inglés a 390 px. |
| UX-19 | Verificado | Preferencias indica si se pueden activar los avisos. Sin reenvío ni IMAP se ofrece «Importar correo EML». El estado en Mis vuelos se identifica como personal. |
| UX-20 | Verificado en Chromium | Compartir distingue invitación y difusión de horarios. El recorrido comprueba copia de los dos enlaces, vista de invitado, lectura y revocación. |
| UX-21 | Verificado sin red en navegador | ZIP con selección de billetes, instrucciones para descomprimir y PDF con privacidad explícita. Se abrió el billete incluido sin red. Queda abrir la copia en Archivos de un iPhone físico en modo avión. |
| UX-22 | Verificado | Datos del viaje separa edición, duplicación y borrado con revisión propia. Probados el ciclo del viaje y la copia entre perfiles. |
| UX-23 | Verificado | La portada prioriza Crear viaje y conserva la demo. Una vez dentro, catálogo y cuenta quedan en la cabecera y Privacidad queda en el pie. |
| UX-24 | Verificado | Hoy, directorio, Agenda y ficha usan fechas localizadas. El comparador conserva fechas ISO para cotejar el valor original. La guía se identifica como española y permite enlazar a visados o compensaciones. Se comprobó el paso a compensaciones con teclado y la versión sin red. |
| UX-25 | Verificado | Chromium y WebKit comprobaron ciclos con y sin datos nuevos, foco en Hoy, Agenda y Cambios, además del día y el alcance después de Atrás y recarga. |
| UX-26 | Verificado | Chromium y WebKit prueban una hora real en primavera, tres en otoño y cambio de día en Manila. Se usa la conversión UTC del servidor. |
| UX-27 | Verificado | Chromium pierde la respuesta de la escritura y luego la del refresco. Se anuncia el guardado y cada localizador recupera solo los tramos esperados, tanto en una reserva de un tramo como en una de dos. |
| UX-28 | Verificado con teclado | Safari a 320 px mostró el resumen y el retorno a Añadir al cerrar. Chromium a 390 px comprobó el salto a un campo inválido y la conservación de entradas al reintentar. Queda validar el anuncio con VoiceOver. |
| UX-29 | Verificado en árbol de accesibilidad y navegador | Safari muestra filtros como botones de alternancia. El contador de Cambios tiene una descripción accesible y las filas anuncian trayecto y fecha. Queda oír los anuncios con VoiceOver. |
| UX-30 | Verificado con teclado y navegador | Importar reservas explica qué originales vuelven a seleccionarse. Chromium verificó pausa, reapertura y huellas de los archivos. Queda verificar el anuncio del progreso con VoiceOver. |

## Verificación

- 223 pruebas de servidor con `python3 -m unittest discover -s tests`. Incluyen horarios, permisos, compartición, notas por día y exportaciones.
- 32 recorridos de Chromium con `python3 tests/web_browser.py`. Hoy y las rutas del mapa pasaron también en WebKit. La prueba de Account con proveedor ficticio agotó el tiempo en una ejecución concurrente y pasó al repetirla de forma aislada.
- Safari en macOS con reservas ficticias. En escritorio se recorrieron Hoy, alta, importación y buscador. A 320 CSS px se comprobaron validación y Compartir en español, y Hoy, alta, billetes, Cambios, invitaciones y copia en inglés. A 390 CSS px se revisaron la copia en español y Cambios en inglés. En escritorio se probó el control nativo de ampliación de texto en Hoy y alta.
- La prueba automatizada con axe comprobó 60 combinaciones de vista, ancho e idioma a 320, 390 y 1200 CSS px. La matriz de texto al 200 % en WebKit comprobó que la portada, las vistas y los diálogos cabían sin desplazamiento horizontal y que sus controles visibles conservaban el texto. [WCAG 2.2 del W3C](https://www.w3.org/TR/WCAG22/)
- Quedan el anuncio hablado de los errores, el contador y el progreso de lotes con VoiceOver, y abrir el ZIP en Archivos de un iPhone físico en modo avión. Se verificaron el árbol accesible, el retorno de foco y la copia con red bloqueada en navegador. La interfaz de control de Safari no permitió comprobar lo que anunció VoiceOver. No hubo un iPhone físico accesible.
