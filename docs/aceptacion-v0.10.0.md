# TripPanel 0.10.0 · Asistentes, billetes y cambios de viaje

Candidata del 13 de diciembre de 2026 sobre [v0.9.1](https://github.com/Ulzuhan/trippanel/tree/v0.9.1), commit `382daaa`. Los resultados de esta hoja corresponden al laboratorio local. La publicación, el alta de clientes y la validación de producción son operaciones independientes.

## Objetivo

Que una persona pueda conectar su asistente sin copiar una clave de cuenta, saber qué puede hacer y revocar su acceso. Durante el viaje debe poder abrir el billete correcto sin cobertura y decidir qué hacer si una reserva cambia. La interfaz debe funcionar en español e inglés, en móvil, con teclado y con ampliación de texto.

## Criterios de aceptación

| Prioridad | Tarea y umbral | Evidencia local | Qué falta |
| --- | --- | --- | --- |
| P0 | Conectar un asistente en menos de 60 s y revocarlo en tres pulsaciones o menos | Desde **Menú → Asistentes → Revocar** son tres pulsaciones. Chromium y WebKit completan el consentimiento con Account local, la reducción de permisos y el canje. [Recorrido](../tests/mcp_oauth_browser.cjs) | Cronometrar a personas que no conozcan el producto. El tiempo de automatización no mide comprensión. |
| P0 | Cada asistente opera dentro del viaje elegido y del papel vigente | El servidor comprueba PKCE, retorno exacto, recurso, sesión, alcance consentido y membresía. Se ensayan rechazo, expiración, pérdida de rol, retirada del cliente, restauración y revocación. [Pruebas](../tests/test_mcp_oauth.py) | Probar la configuración final del operador antes de anunciar cada cliente. |
| P0 | Distinguir conexión OAuth y clave manual, viajes cubiertos, estado y último uso | Desde cada viaje se ven también las claves de cuenta y se pueden revocar en tres pulsaciones. La lista avisa si pierde la red. Al volver, actualiza el papel sin borrar el borrador. Se distingue entre falta de registro y pérdida del viaje. [Pruebas](../tests/assistants_browser.cjs) | Confirmar que usuarios nuevos entienden la diferencia entre un viaje y la cuenta completa. |
| P0 | Abrir el siguiente billete o QR autorizado en una o dos pulsaciones | **Hoy** da acceso directo y **Modo aeropuerto** agrupa por tramo. El recorrido a 320 px abre el segundo PDF en dos pulsaciones y el QR desde el ZIP extraído sin conexiones de red. El HTML independiente con PDF incrustado requiere abrir el HTML, guardar el PDF y abrirlo. Son tres acciones desde fuera de la copia. [Ensayo](../tests/airport_browser.cjs) | Repetir en iPhone y Android físicos, incluido el visor del sistema. |
| P0 | Detectar una copia antigua y evitar atribuirse documentos de otra persona | Fecha, zona, selección y actualización. Se distingue un QR privado de otro compartido aunque tengan el mismo nombre. Se probó la sustitución, cancelación y cambio de hora. [Alcance real](copia-sin-conexion.md) | La visibilidad del documento no acredita su titular. Comprobar en el billete. Una descarga generada puede haberse cancelado o borrado. |
| P0 | Cero fallos críticos de accesibilidad y cero documentos ajenos en los casos ensayados | Pruebas de aislamiento por persona y viaje, WCAG automatizadas y texto al 200 %. [Accesibilidad](../tests/accessibility_browser.cjs) · [Documentos](../tests/test_booking_documents.py) | Escucha real con VoiceOver. Las pruebas automáticas cubren solo los casos descritos. |
| P1 | Encontrar una reserva en tres pulsaciones o menos | Desde **Hoy** se abre **Reservas y billetes** y el cursor pasa al buscador. Se puede escribir y abrir el resultado. Desde otra vista se añade una pulsación para volver a Hoy. [Recorrido](../tests/directory_browser.cjs) | Medir también retrocesos, tiempo y solicitudes de ayuda en primer uso. |
| P1 | Crear un viaje, escoger su zona y guardar la primera reserva | Sugerencias de zonas horarias. Importar o escribir los datos desde la misma tarjeta. **Grupo de viaje → Permisos del grupo** explica los roles. | Objetivo de al menos el 90 % de tareas completadas sin ayuda. |
| P1 | Comprender qué ha cambiado y qué requiere intervención | Cambios reúne pendientes y fuentes personales. Se pueden comparar dos correos privados o un correo y la reserva. El margen distingue retrasos, falta de datos y traslado estimado. [Recorrido de correo](../tests/mail_schedule_browser.cjs) | El recuento de viajeros requiere una cantidad explícita. Los ocupantes no se infieren. |
| P1 | Evitar duplicar tramos y sobrescribir horarios por una coincidencia ambigua | Se compara el itinerario completo antes de insertar. Un revisor puede cerrar una discrepancia o rechazar un horario sin modificar la reserva ni notificar al grupo. Reimportar el mismo correo o archivo no reabre lo rechazado. [Pruebas](../tests/test_reservation_review.py) | Los conflictos inciertos requieren revisión humana. |
| P2 | Compatibilidad, rendimiento, CI y retorno | SDK 1.30.0 y 2.3.0, Playwright 1.66.0 y axe-core 4.14.1. [Mediciones de 320 tramos y 32 PDF](rendimiento-v0.10.0.md) · [Ensayo de retorno](../tests/connection_rollback.py) | Ejecutar CI remota, imágenes AMD64 y ARM64, portal de Account por HTTPS y Trivy en Linux al preparar el PR. |

## OAuth y decisiones de alcance

En [Codex CLI](../tests/codex_mcp_login.py) el inventario pasó de tres herramientas de lectura a ninguna al revocar, caducar o perder el viaje. Denegar el acceso no creó una credencial. [Claude Code en Linux](../tests/claude_mcp_login.py) conectó en un proceso nuevo tanto con registro asistido como con identificador previo. Tras revocar, ambos clientes recibieron HTTP 401. Las dos generaciones del [SDK de Python](../tests/mcp_client_smoke.py) completaron llamadas MCP, lectura de un solo viaje, revocación, caducidad, pérdida de acceso y rechazo de una nueva autorización.

El registro asistido exige una única dirección de retorno previamente autorizada. El cliente recibe un acceso de una hora y debe recabar un nuevo consentimiento para continuar. Se ensayó por separado la rotación interna con [GoTrue y PostgreSQL temporales](../tests/gotrue_smoke.py). La revocación mantuvo la sesión de la persona en la web. Tras retirar el grupo, la siguiente revisión de Account suspendió el acceso. Recuperar el grupo no reactivó las credenciales.

**Límites de cliente.** En macOS con un perfil temporal de Claude Code no se pudo confirmar el uso desde un proceso nuevo. Quedan pendientes ChatGPT y Claude web. La [guía de alta, diagnóstico y comprobación](oauth-mcp.md) detalla los resultados por cliente.

Para evitar almacenar documentos privados de forma permanente en equipos compartidos, la agenda sin red emplea el ZIP descargado. El navegador conserva únicamente el resumen local descrito en la [guía de la copia](copia-sin-conexion.md). La revocación posterior de permisos no elimina archivos ya descargados.

## Pruebas locales

Pasaron 268 pruebas de Python, 15 de Node y 36 recorridos de Chromium. WebKit completó nueve recorridos de aceptación, aeropuerto, documentos, revisión de reservas, asistentes, OAuth, Hoy, correo y horarios sin conexión. Ambos motores completaron además el flujo OAuth con un emisor de Account temporal. El control de idiomas cubrió 1.197 textos de la interfaz y 540 mensajes del servidor. La revisión de accesibilidad cubre 18 vistas o estados en 3 anchos y 2 idiomas, 108 comprobaciones en Chromium con axe-core y 108 en WebKit con texto ampliado al 200 %. Se incluyen OAuth desactivado, el cambio de viaje a uno de solo lectura y la recuperación del foco tras un error. También se comprobaron el cierre de sesión entre pestañas y la vuelta a Cambios desde una pestaña de la candidata tras arrancar 0.9.1.

### Safari y dispositivos virtuales

- En una ventana privada de Safari de macOS se abrió el viaje de ejemplo y se revisó la dirección MCP. Escape devolvió el foco a **Asistentes**. En el consentimiento solo venía marcada la lectura. Al desmarcarla y continuar sin permisos, Safari mostró el error y devolvió el foco a la primera casilla. Se comprobó también el formulario en inglés. Se inspeccionó el árbol de accesibilidad sin activar VoiceOver. El campo de URL multilínea pasó la prueba de texto ampliado en WebKit. En una segunda visita con Safari se comprobó la dirección completa, el aviso cuando aún no hay viajes y el retorno del foco al cerrar desde el campo.
- [Safari y Archivos en un iPhone 17 simulado](ios-v0.10.0.md) abrieron las dos versiones de la agenda, el PDF y el QR con el servidor detenido. Se corrigió la fecha de 1980 del HTML y se repitió la descarga con dos nombres que incluyen la hora UTC. El QR anterior al cambio quedó identificado.
- [Chrome y visores de Android 15 en un Pixel 7 emulado](android-v0.10.0.md) abrieron ambas versiones en modo avión sin wifi ni datos. En las dos plataformas se verificaron los bytes y se decodificaron los QR de las capturas. Las copias no incluían el PDF privado del otro viajero.

### Cómo repetir las pruebas

Desde la raíz, con las dependencias de [CI](../.github/workflows/ci.yml) disponibles, se puede repetir la validación local con estos comandos.

```sh
python3 -m unittest discover -s tests
node --test tests/atlas.test.cjs tests/day_route.test.cjs tests/i18n.test.cjs
python3 tests/web_browser.py
python3 tests/web_browser.py accessibility_browser.cjs
TRIPPANEL_BROWSER=webkit TRIPPANEL_ACCEPTANCE_BROWSER=webkit TRIPPANEL_AIRPORT_BROWSER=webkit \
  TRIPPANEL_REVIEW_BROWSER=webkit TRIPPANEL_TODAY_BROWSER=webkit python3 tests/web_browser.py \
  acceptance_browser.cjs airport_browser.cjs booking_documents_browser.cjs reservation_review_browser.cjs \
  assistants_browser.cjs mcp_oauth_browser.cjs today_offline_browser.cjs mail_schedule_browser.cjs offline_schedule_browser.cjs
python3 tests/with_local_account.py node tests/account_tabs.cjs
python3 tests/with_local_account.py node tests/mcp_oauth_browser.cjs
TRIPPANEL_BROWSER=webkit python3 tests/with_local_account.py node tests/mcp_oauth_browser.cjs
```

Las pruebas con SDK, las de rendimiento y las de navegador usan bases de datos efímeras. Los comandos de cada ensayo están en las guías enlazadas. Para probar la vuelta a la versión anterior en una carpeta temporal se puede usar

```sh
previo=$(mktemp -d)
git archive v0.9.1 | tar -x -C "$previo"
python3 tests/connection_rollback.py --previous "$previo"
python3 "$previo/tests/with_local_account.py" node "$PWD/tests/account_rollback_browser.cjs"
```

La [imagen de retorno](../release/rollback-image) coincide con el índice de 0.9.1 publicado para ambas arquitecturas. Se verificó su procedencia frente al commit del tag. El ensayo local alterna los servidores desde el código fuente con una única base SQLite temporal y el mismo puerto. En la secuencia 0.9.1 → candidata → 0.9.1 → candidata se conservan el horario, la discrepancia cerrada y la propuesta rechazada. La clave manual y el acceso OAuth de 0.9.1 que se revocaron en la candidata siguen dando HTTP 401. Otra autorización OAuth, concedida en la candidata, funciona en las dos versiones.

### Activación y vuelta atrás

1. En un entorno de prueba, conservar la configuración anterior y una copia recuperable de los datos. Revisar los identificadores y retornos exactos de `TRIPPANEL_MCP_CLIENTS` antes de reiniciar el servicio. La candidata rechaza entradas repetidas, comodines y retornos con parámetros. [Guía de alta](oauth-mcp.md).
2. Con un viaje ficticio comprobar el emisor, la URL de recurso, el consentimiento de solo lectura, una lectura permitida y el rechazo posterior a la revocación. Sin clientes configurados, comprobar el diagnóstico y las opciones manuales. Inspeccionar también un billete individual y una propuesta pendiente.
3. Si falla el aislamiento por viajero, detener el ensayo y retirar el acceso afectado. Para volver a 0.9.1, conservar el volumen actual, recuperar el entorno anterior y arrancar la imagen de retorno por digest según el [procedimiento de despliegue](despliegue-kaicorp.md). Revisar los avisos y el historial antes de volver a habilitar el acceso.
4. Comprobar que las credenciales revocadas siguen dando HTTP 401 y que el mismo correo no reabre lo rechazado. En el despliegue de prueba hay que repetir el control con Account bajo el mismo origen HTTPS. En 0.9.1 el cliente debe conocer de antemano su identificador. Volver a esa versión interrumpe las altas que dependan del registro asistido.

## Validación externa pendiente

No hay resultados de participantes ni de teléfonos físicos para esta candidata. La escucha con VoiceOver sigue pendiente. Se mantiene el [guion de viaje y de VoiceOver](aceptacion-v0.9.0.md#pruebas-externas-pendientes) con estas ampliaciones.

1. En iOS y Android guardar y extraer el ZIP en almacenamiento local. Cerrar el navegador, activar modo avión y comprobar que el wifi siga apagado. Abrir agenda, PDF individual y QR. Comprobar que el billete ajeno está ausente. Reconectar, cambiar un horario y sustituir un archivo sin renombrarlo. Distinguir la copia vieja de la actualizada.
2. En Safari con VoiceOver, en ambos idiomas, escuchar el nombre del cliente, el viaje, los permisos, las casillas desactivadas y el mensaje al intentar continuar sin permisos. Volver al menú y comprobar que se oye qué conexión se revoca. Repetir el resumen de errores, el contador de Cambios y la pausa y reanudación de una importación.
3. Cinco personas nuevas reciben perfiles ficticios y un cliente MCP preparado. Cada una realiza seis tareas sin instrucciones sobre la interfaz. Crear el viaje con una primera reserva, encontrar el billete, resolver una reprogramación, abrir la copia sin red, conectar el asistente solo para lectura y revocar el acceso. Medir desde que se presenta la tarea hasta verificar su resultado. Registrar tiempo, pulsaciones, retrocesos y ayuda. Una tarea completada con ayuda no cuenta como autónoma. Se requieren al menos 27 de 30 tareas autónomas y ninguna exposición de datos ajenos. Si se abre un documento ajeno, detener el ensayo y corregir antes de repetir.
4. Comprobar ChatGPT en una instalación de prueba HTTPS, con el retorno mostrado por el cliente. Repetir la revocación y el rechazo fuera del viaje. Usar siempre datos ficticios.

## Correspondencia con GitHub

Los tres asuntos estaban abiertos al revisarlos. Esta tabla relaciona sus criterios con pruebas locales, incluidas las de funciones que ya existían en 0.9.1. No se modificaron los asuntos ni se aprobaron ramas de Renovate.

### [#20 · Enlaces, reconciliación y adjuntos](https://github.com/Ulzuhan/trippanel/issues/20)

| Criterio | Resultado y evidencia |
| --- | --- |
| 1. Enlace privado por MCP | Verificado. `add_booking` admite URL y enlaces etiquetados por tramo. Se comprueba qué ve cada viajero y la exclusión del buzón personal, del resumen público, de ICS y de las lecturas MCP. [API](../tests/test_trip.py) y [acciones en móvil](../tests/links_browser.cjs). |
| 2. Reprogramación repetida y cancelación con historial | Verificado. Se conservan el horario anterior y el calendario hasta aprobar. La [prueba bilingüe](../tests/test_trip.py) modifica un solo vuelo y emite un aviso. Se prueban [cancelación local, reintentos y coincidencia parcial multitrayecto](../tests/test_reservation_review.py). Las ambigüedades quedan para revisión. |
| 3. Alojamiento sin hora | Verificado con «Hora pendiente» en [Hoy](../tests/today_offline_browser.cjs), [HTML e impresión](../tests/test_itinerary_clocks.py). No se inventa medianoche. |
| 4. Ferry con dos PDF privados y una imagen compartida | Verificado mediante [descarga, exportaciones, sustitución y permisos MCP](../tests/test_booking_documents.py). Se prueban también dos QR con el mismo nombre y distinta visibilidad. Invitar a miembros sigue siendo una acción de la web. |

### [#21 · Impacto, asistentes, fuentes y copia](https://github.com/Ulzuhan/trippanel/issues/21)

| Criterio | Resultado y evidencia |
| --- | --- |
| 1. Ferry y vuelo con billetes separados | Verificado con cinco márgenes hasta el cierre de equipaje, traslado estimado y comparación del horario en [móvil](../tests/mail_schedule_browser.cjs). Se diferencian [incertidumbre, riesgo y solapamiento](../tests/test_itinerary_clocks.py). Se prueban también [noches sin cubrir, traslados, destinatarios y avisos sin duplicar](../tests/test_planning_alerts.py). La entrega a buzones o dispositivos reales queda fuera del laboratorio. |
| 2. Dos autorizaciones independientes | Verificado con [dos viajeros](../tests/test_mcp_oauth.py), reducción de permisos y revocación independiente. Se ensaya la retirada del registro de un cliente y su reposición. La retirada del registro puede ser temporal. Para impedir la reactivación se debe revocar la conexión. [Compatibilidad por cliente](oauth-mcp.md). |
| 3. Dos confirmaciones con distinta ocupación | Verificado en [Chromium y WebKit](../tests/mail_schedule_browser.cjs). Una recogida para tres y una estancia para dos siguen accesibles en la bandeja personal después de comparar. Las reservas no cambian. [Privacidad entre destinatarios](../tests/test_trip.py). Se comparan cantidades explícitas del texto, sin interpretar adjuntos. |
| 4. Billete en modo avión | Parcial. Se verificaron el PDF y el QR antes y después del cambio en [Android emulado en modo avión](android-v0.10.0.md) y en [iOS simulado con el servidor detenido](ios-v0.10.0.md). Falta el ensayo físico, en particular el modo avión en iOS. |

### [#38 · Dependencias](https://github.com/Ulzuhan/trippanel/issues/38)

La [CI](../.github/workflows/ci.yml) prueba el SDK MCP 2.3.0 junto con 1.30.0 en entornos separados. Pasaron localmente ambas versiones y los recorridos con Playwright 1.66.0 y axe-core 4.14.1. Queda confirmar la ejecución en GitHub.

Se mantiene fijada la acción de Trivy por SHA y el binario por versión `v0.77.0`. La propuesta de Renovate de sustituir la versión por un commit no se aplicó. El [instalador de la acción](https://github.com/aquasecurity/setup-trivy/blob/3fb12ec12f41e471780db15c232d5dd185dcb514/action.yaml) entrega ese valor al [descargador de versiones publicadas](https://github.com/aquasecurity/trivy/blob/75c4dc0f45c5d7ffd05ae26df1e0c666787bdf2a/contrib/install.sh), que busca un tag.
