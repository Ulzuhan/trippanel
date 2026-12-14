# Objetivo de TripPanel v0.11.0 · Horizonte

Candidata local del 14 de diciembre de 2026 en `feat/v0.11.0-horizonte`, desde `5795924`. La referencia para el retorno es [v0.10.0](https://github.com/Ulzuhan/trippanel/tree/v0.10.0).

**Resultado buscado.** Un viajero puede abrir el próximo billete, entender una incidencia y situar las reservas del grupo sin perder el contexto del viaje. Para quien prepara la ruta, elegir un día actualiza la agenda y el mapa a la vez. Para quien revisa una propuesta, se ve qué cambia, para quién y qué margen queda antes de aprobar.

[Viaje en escritorio](visuals/horizonte-costa-vasca.png) · [Hoy en móvil](visuals/horizonte-hoy.png) · [Cambios en móvil](visuals/horizonte-cambios.png)

Las tres capturas proceden de WebKit conectado a la aplicación compilada a través de Go. Los trayectos, horarios y correos son datos de prueba.

## React y Go como requisito de la versión

**P0. La web debe ser React + Go** para unificar la experiencia y el mantenimiento con las demás herramientas del portfolio. La entrega debe cumplir los cuatro puntos siguientes.

- Renderizar con React y TypeScript el inicio, Mis viajes, la navegación y las vistas Hoy, Viaje y Cambios. Compartir acciones, iconos, idioma y estados. Integrar los controles existentes sin perder la edición, el historial, el foco, los enlaces ni los permisos.
- Servir la web pública con Go, incluidos la selección de idioma, los recursos locales y el acceso a la API en el mismo origen. Ejecutar esta ruta en la imagen de producción. Ejecutar la aplicación completa en un solo proceso Go con SQLite. Sustituir las fuentes antiguas de la web por módulos TypeScript, compilar los recursos con Vite y migrar también los trabajos, las herramientas de datos y las pruebas de publicación. La autorización y los secretos permanecen del lado del servidor.
- Compartir con DocDrop la estructura `src/`, `cmd/trippanel/` e `internal/`, el empaquetado local con Vite y los comandos de desarrollo, compilación y pruebas. No descargar módulos en tiempo de navegación.
- Comprobar tipos, compilación, pruebas Go, regresión de la aplicación y recorridos reales a través de Go antes de dar por aceptado el cambio. Documentar cómo verificar la imagen y volver a la versión anterior.

## Alcance del rediseño

TripPanel v0.11.0 · Implementar en el repositorio real el rediseño aprobado «Horizonte» como base para cualquier viaje, manteniendo las capacidades de v0.10.0 y separando claramente producto y simulación.

1. Revisar la interfaz y las restricciones de accesibilidad, privacidad, traducción y rendimiento. Documentar en el proyecto el alcance, criterios verificables y las extensiones previstas. Usar revisiones adversariales independientes para detectar regresiones y corregirlas.
2. Crear un sistema visual coherente y reutilizable en español e inglés con la identidad azul marino, amarillo, tipografía local, superficies, iconos, formularios, estados y diálogos. Resolver móvil, escritorio, modo claro y oscuro, teclado y zoom. Conservar las tres áreas Hoy, Viaje y Cambios y el acceso a Asistentes.
3. Renovar Mis viajes y la cabecera con una identidad visual generada localmente y accesible, sin depender de un país, fotos externas o coordenadas. Admitir múltiples destinos, itinerarios de distinta duración y zonas, nombres largos y viajes vacíos.
4. Dar prioridad en Hoy al próximo tramo, billete personal vigente, tiempos, riesgos y agenda. En Viaje, integrar agenda y mapa, selección por días, acceso a ideas, reservas, gastos, preparativos, grupo y copia con las funcionalidades reales. Hacer clara en Cambios la revisión, consecuencias y permisos. Reducir controles redundantes. Evitar funciones de muestra y destinos fijos.
5. Preparar puntos de extensión para mapas avanzados, colaboración contextual, reparto de gastos, copias sin red y propuestas de asistentes. Respetar permisos de cada viajero, lectura compartida, OAuth, filtros, enlaces y datos existentes. Las funcionalidades nuevas completas de versiones posteriores quedan en su hoja de ruta.
6. Validar recorridos críticos, regresión, teclado, traducciones, vistas estrechas y amplias, contraste, viajes con y sin mapa, varios destinos y casos límite. Aspirar a ver la primera reserva antes de 350 px a 390 × 844, y el billete y el siguiente riesgo en la primera pantalla de Hoy. Registrar pruebas y limitaciones. Dejar cambios locales de v0.11.0 listos para revisión con documentación de versión. No publicar, etiquetar ni desplegar en esta fase.

## Criterios de aceptación y resultados

| Prioridad | Recorrido | Qué debe cumplirse | Evidencia local |
| --- | --- | --- | --- |
| P0 | Inicio y cuenta | Crear y cambiar de viaje, entrar desde una invitación, cerrar una sesión y mantener la independencia de otra. Menú de Asistentes accesible en el móvil. | [Menú React](../src/AccountMenu.tsx), [sesiones](../tests/account_tabs.cjs) y [OAuth](../tests/mcp_oauth_browser.cjs). Se ensayaron el consentimiento, la selección de permisos y la revocación con Account. |
| P0 | Hoy | El billete autorizado y la advertencia más próxima caben en la primera pantalla. Expirar el último tramo conserva un control útil con foco. | [Hoy](../src/Today.tsx), [reloj sin conexión](../tests/today_offline_browser.cjs) y [foco](../tests/focus_horizon_browser.cjs). |
| P0 | Viaje | Alternar entre persona y grupo, filtrar por día y volver del mapa a la reserva correcta con el teclado. Conservar el día al cambiar de ancho. | [Agenda](../src/Journey.tsx) y [pruebas del mapa](../tests/map_horizon_browser.cjs). Se ensayaron el meridiano de 180°, una estancia intermedia, la caída de la cartografía, distintos husos horarios y una ruta de tren con seis paradas en cuatro puntos. |
| P0 | Cambios | Revisar el antes y el después, la fuente, los viajeros y el margen de conexión. Solo los revisores autorizados deciden. El cambio local no modifica la reserva del proveedor. | [Bandeja](../src/Changes.tsx), [revisión](../tests/reservation_review_browser.cjs) y [regresión de teclado](../tests/focus_horizon_browser.cjs). |
| P0 | Privacidad | Sin peticiones externas al explorar el viaje. Los mapas de calles son voluntarios. Los permisos limitan la información enviada al navegador. El enlace público y el calendario mantienen sus restricciones. | [Viaje sin proveedor](../tests/horizon_browser.cjs), [calles](../tests/street_map_browser.cjs), [documentos](../tests/booking_documents_browser.cjs) y [pruebas de imagen](../cmd/imagecheck/main.go). |
| P0 | Compatibilidad | Reutilizar la base SQLite y la sesión en el paso de v0.10.0 a Go, retorno a v0.10.0 y segunda actualización. | [Prueba de actualización](../cmd/imagecheck/main.go) en un volumen temporal con billetes, notas, gastos, enlace compartido, copia y restauración. [Prueba de OAuth](../cmd/imagecheck/connection.go) con un mismo origen, una autorización vigente, dos revocaciones y dos incidencias cerradas. |
| P1 | Cualquier destino | Las tarjetas se distinguen antes de añadir reservas o coordenadas. Un vuelo Madrid–París no ofrece la guía filipina. Hay acceso voluntario por destino. | [Portadas](../src/Cover.tsx) y [recorridos de extremo a extremo](../tests/horizon_browser.cjs) con un viaje vacío, nombres largos en varios alfabetos, costa vasca y viaje de ejemplo. |
| P1 | Accesibilidad | Usar teclado en menú, tarjetas, filtros, mapa y diálogos. Comprobar 320, 390 y 1200 px, texto al 200 %, español e inglés, modo claro y oscuro. | [Pruebas automatizadas](../tests/accessibility_browser.cjs). La matriz de contraste usa axe en Chromium. WebKit comprueba el ajuste del texto. |

### Medidas de la interfaz

A 390 × 844, con la fuente local y los mensajes de ejemplo m01 a m03, se midió la posición vertical del borde superior de cada elemento desde el inicio de la pantalla. Son medidas del escenario ensayado. Los títulos largos y la ampliación del texto pueden aumentar la altura.

| Elemento | Chromium | WebKit | Criterio |
| --- | ---: | ---: | --- |
| Abrir billete en Hoy | 318 px | 318 px | Visible antes de la barra inferior |
| Aviso de cambio en Hoy | 433 px | 433 px | Visible antes de la barra inferior |
| Primera reserva en Viaje | 335 px | 335 px | Menos de 350 px |

La primera revisión situaba la reserva en 425 px. Agrupar ámbito, día y mapa ahorró una fila en móvil. Se conservó el encabezado accesible de la agenda. Los controles del mapa tienen 44 px de área táctil y el índice distingue varias paradas en una ubicación. La navegación por teclado conserva el foco aunque lleguen cambios en segundo plano, se apruebe una propuesta o termine un trayecto sin red.

## Cómo ampliar TripPanel

| Área | Base entregada | Ampliación futura y límite |
| --- | --- | --- |
| Cartografía | El filtro de la agenda alimenta las paradas, la selección y el índice. El mapa local funciona sin proveedor de calles. | Añadir capas o rutas más precisas sobre las paradas visibles. Cualquier proveedor que reciba la zona del viaje necesita una elección explícita del viajero. |
| Colaboración | Grupo, permisos, notas por día, propuestas y votos de ideas. | Asociar comentarios a una reserva o punto por identificador y revisión. Comprobar el acceso en cada lectura y escritura. |
| Gastos | Importes por moneda, visibilidad y vínculo con la reserva. | Modelar participantes, porcentajes y liquidaciones. Mantener la separación por moneda y excluir los costes privados de las sumas compartidas. |
| Sin cobertura | Copia personal, documentos elegidos y detección de copia antigua. | Resolver conflictos por revisión al sincronizar. No guardar en caché respuestas privadas de sesión u OAuth. |
| Asistentes | Autorización por viaje y permisos, cola de propuestas e historial. | Abrir el contexto de una propuesta desde una reserva. Mantener el consentimiento, la revocación y la decisión humana donde correspondan. |

## Arquitectura de entrega

- [React y TypeScript](../src/) organizan los recorridos, formularios y diálogos. El [empaquetado](../vite.config.mts) tiene cinco entradas para aplicación, consentimiento, guía, copia local y avisos. Leaflet se importa desde npm. El navegador recibe JavaScript generado a partir de estas fuentes. La copia conserva su agenda HTML aunque el visor limite los scripts.
- [TripPanel](../cmd/trippanel/main.go) sirve la web y llama directamente a [la aplicación Go](../internal/domain/http.go). SQLite conserva el esquema, los documentos y los permisos. Las credenciales y los secretos permanecen en el servidor. Los subcomandos de correo, copia, restauración y sonda usan el mismo binario.
- [La imagen](../Dockerfile) incluye las herramientas nativas para documentos y OCR. La interfaz se compila antes de empaquetar el servicio. El motor [OSRM](../deploy/osrm/Dockerfile) sigue siendo opcional y separado.
- Las pruebas de interfaz en `tests/*.cjs` usan Node y Playwright sobre el servicio Go local. [El SDK de MCP](../tests/mcpsdk) se prueba en un módulo de Go independiente. [La automatización de publicación](../cmd/release) verifica las dos arquitecturas y las etiquetas.

## Validación local de la candidata

El 14 de diciembre de 2026 se realizó una instalación limpia. Pasaron la comprobación de TypeScript estricto, los cinco paquetes de Vite, las 21 pruebas unitarias del cliente, Go con detector de carreras, `go vet` y el SDK oficial de Go de MCP. También se compiló el binario de Linux amd64.

- El [lanzador de navegador](../cmd/webcheck/main.go) completó 39 recorridos, incluida la comprobación de accesibilidad, y una segunda selección de 13 con WebKit. Los ensayos de Account, OAuth e IMAP usan instalaciones efímeras separadas. La prueba local de Account con GoTrue y PostgreSQL usó la revisión `318e2fa`. La CI del PR verifica la revisión `3dfb3a0` incorporada en main por el PR #45.
- Como control adicional se ejecutaron 121 pruebas históricas contra el servidor Go. Pasaron 107 sin adaptar. Las otras 14 dieron diferencias que se investigaron por separado. Cuatro buscaban texto también dentro del paquete estático incrustado en el HTML. Cuatro sustituían funciones del proceso anterior para simular el motor de rutas, el importador o la cola de documentos. Seis dependían de recursos y marcado retirados, del orden de las cookies o de inyectar un fallo en el antiguo servidor. La [regresión nativa](../internal/domain/migration_test.go) comprueba las cookies por sus atributos, el contenido visible y la confidencialidad de los datos, las copias con SQLite en uso, el cambio de volumen, las descargas PDF simultáneas y la precisión monetaria. [La capa web](../internal/web/web_test.go) verifica también la elección de idioma. Los casos de [importación](../internal/domain/booking_import_test.go) y el [motor de rutas real](../cmd/osrmcheck/main.go) comprueban los comportamientos sin depender de esas simulaciones. La comparación no acredita una equivalencia prueba por prueba de toda la suite histórica.
- El ensayo de actualización en Linux arm64 usa la [imagen anterior fijada por digest](../release/rollback-image) y datos ficticios. La autorización vigente siguió funcionando al volver a v0.10.0 y al reabrir la candidata. El permiso OAuth y la clave manual revocados siguieron rechazándose. La reentrega de ambos correos mantuvo cerradas las incidencias. La restauración en un archivo nuevo invalidó también el enlace compartido y la autorización que seguía activa. El procedimiento de vuelta atrás se detalla en [autoalojamiento](autoalojamiento.md).
- Se inspeccionaron las capas de las imágenes de TripPanel y OSRM para Linux arm64. Ambas quedaron libres de intérprete y archivos del entorno anterior, incluyendo las ayudas de depuración que incorporaba la distribución. Trivy 0.77.0 no indicó hallazgos altos o críticos con corrección disponible en los paquetes analizados. OSRM calculó los cuatro puntos de la red de prueba y respondió correctamente fuera de cobertura.
- Con 320 reservas y 32 documentos, las medianas locales de la consulta del viaje fueron 9 ms en Chromium y 10 ms en WebKit. La descarga ZIP tardó 28 y 29 ms respectivamente. El [ensayo de rendimiento](../tests/performance_browser.cjs) usa bucle local y datos sintéticos. La latencia de la red de producción queda fuera de estas medidas.
- La [comprobación de índices OCI](../cmd/release/main_test.go) ensayó una unión de dos plataformas con datos sintéticos y el rechazo de capas alteradas, revisiones equivocadas, plataformas duplicadas y atestaciones ausentes o de otra imagen.
- Quedan fuera de la validación local la CI remota con las dos arquitecturas, la promoción del índice firmado, el despliegue, los teléfonos físicos y la escucha real con VoiceOver.

### Reproducir las pruebas principales

Desde la raíz del repositorio instala las [dependencias nativas](../README.md#arrancar). Los recorridos de navegador requieren Playwright, axe y los navegadores indicados en [CI](../.github/workflows/ci.yml).

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
go vet ./...
go -C tests/mcpsdk test -count=1 ./...
go run ./cmd/webcheck horizon_browser.cjs map_horizon_browser.cjs focus_horizon_browser.cjs accessibility_browser.cjs
TRIPPANEL_ROUTE_BROWSER=webkit go run ./cmd/webcheck horizon_browser.cjs
go test ./internal/domain -count=1 -run '^TestAccountBrowser$' -args node tests/account_tabs.cjs
go test ./internal/domain -count=1 -run '^TestAccountBrowser$' -args node tests/mcp_oauth_browser.cjs
go test ./internal/domain -count=1 -run '^TestImapBrowser$' -args node tests/imap_browser.cjs
```

El [ensayo con contenedores](reversion-reservas.md#ensayo-reproducible-con-datos-ficticios) describe la secuencia de actualización y retorno. Con `TRIPPANEL_PREVIEWS` apuntando a un directorio local existente, el recorrido Horizonte guarda capturas opcionales.
