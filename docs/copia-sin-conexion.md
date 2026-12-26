# Viajar sin conexión con TripPanel

## Preparar una copia en el dispositivo

1. Abre TripPanel con cobertura en el navegador donde vas a consultarlo. Si lo has añadido a la pantalla de inicio, empieza desde ese icono. Según el sistema, la [aplicación instalada](https://web.dev/learn/pwa/installation/) y el navegador pueden tener almacenes distintos.
2. Abre **Hoy** o **Billetes** y pulsa **Guardar copia → Preparar copia**. Se incluyen los horarios confirmados en los que participas y las paradas del mapa. Elige los PDF, PNG o JPEG que necesitas. Cada archivo admite hasta 4 MiB y la selección de un viaje, 32 MiB.
3. En la primera copia, inventa una frase larga y exclusiva de este dispositivo, de al menos 12 caracteres. Necesitarás la misma frase para todos los viajes guardados en ese navegador. No se envía al servidor y no hay forma de recuperarla.
4. Pulsa **Abrir copia local**, desbloquea y comprueba que puedes leer cada billete. Antes de viajar, activa el modo avión, desactiva el wifi y cierra la aplicación. Vuelve a abrirla desde el mismo icono o entra en la raíz de TripPanel o en `/device.html`. Si hay varios viajes, se puede cambiar desde el título.
5. Conserva en Archivos una copia aparte de los documentos imprescindibles. Borrar los datos del sitio, usar navegación privada o liberar espacio puede dejarte sin la copia del navegador. [Política de almacenamiento de WebKit](https://webkit.org/blog/14403/updates-to-storage-policy/).

## Agenda, mapa y cambios

El visor indica la fecha y la antigüedad de la copia. En **Mapa** puedes filtrar por día, tocar un punto, centrarlo desde la lista y ampliar el fondo de referencia. Las líneas unen paradas y no describen rutas transitables. Las calles, el cálculo de rutas y las indicaciones externas requieren conexión. En **Billetes** puedes ampliar un documento, recorrer las páginas del PDF y desplegar su texto si existe. Las imágenes escaneadas carecen de esa capa de texto.

**Anotar un cambio** guarda un borrador en este navegador. Al volver la red, abre **Borradores → Comparar con el viaje**. Revisa la hora original, la actual y la de tu propuesta. Si hay conflicto, elige qué hacer. Si el viaje vuelve a cambiar antes de enviar, se pide una nueva comparación. Si se pierde la respuesta, vuelve a comparar antes de reintentarlo. El servidor reconoce la propuesta ya recibida. Ningún borrador se envía al recuperar cobertura.

Cuando aparezca **Actualizar copia**, vuelve al viaje y revisa la selección de billetes. Si cancelas la preparación o falta un archivo, se conserva la copia anterior. Una actualización completada conserva los borradores y la referencia original de cada edición. El aviso de antigüedad también tiene en cuenta los puntos editados del mapa.

## Acceso y privacidad

- La agenda y los archivos seleccionados se guardan cifrados en IndexedDB con una clave derivada mediante [PBKDF2](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveKey) con SHA-256 y 600 000 iteraciones. Cada escritura cifra los contenidos con [AES-GCM](https://developer.mozilla.org/en-US/docs/Web/API/AesGcmParams) de 256 bits y un vector aleatorio nuevo. Puedes consultar [las recomendaciones de OWASP sobre PBKDF2](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html#pbkdf2).
- Para indicar qué copias existen quedan identificadores opacos, versiones, fecha y contadores locales. La agenda excluye la bandeja de correo, localizadores, notas privadas y enlaces personales. **El billete original puede incluir nombres, localizadores y códigos de embarque.**
- El service worker comparte el registro de los avisos. Al preparar una copia guarda recursos públicos verificados del visor, las tipografías, el mapa de referencia y PDF.js. Las respuestas de la API, los billetes y los mapas de terceros quedan fuera de esa caché. Puedes usar la copia sin activar notificaciones.
- La copia se bloquea al salir del visor o pasar la aplicación a segundo plano. La caducidad de sesión detectada exige entrar de nuevo con la misma cuenta. Cerrar sesión de forma expresa o confirmar otra identidad elimina las copias y los borradores del navegador. Si olvidas la frase, usa **¿Has olvidado la frase?** para eliminarlas y empezar de nuevo. Esta acción no borra viajes del servidor.
- Un dispositivo aislado no conoce las revocaciones nuevas. Al comprobar la cuenta, TripPanel retira los viajes sin acceso y bloquea los billetes pendientes de revisión. Tras contrastarlos con la reserva, descarta los retirados o sustituidos. Los archivos guardados fuera de TripPanel siguen en tu dispositivo.

## Guardar una descarga independiente

1. En **Hoy**, comprueba la hora, el tramo y los viajeros. Primero aparecen los documentos de la versión vigente y, dentro de esa versión, los privados antes que los compartidos. Si dos QR se llaman igual, comprueba quién puede ver cada uno. Abre el documento y contrasta el nombre y la fecha impresos. Solo el billete acredita al titular.
2. En **Guardar copia**, elige los documentos que necesitas. Cada descarga empieza con los billetes desmarcados. Las instrucciones privadas de recogida y devolución se incluyen solo si las eliges en **Opciones de la copia y otros formatos**.
3. Guarda el ZIP en almacenamiento local, extráelo y conserva la carpeta completa. El nombre de la descarga incluye la fecha y la hora UTC de generación, por ejemplo `viaje-sin-conexion-20261213-120058Z.zip`. Dentro, la agenda indica la hora en la zona del viaje. Abre `viaje.html` o `trip.html`. Si el visor bloquea enlaces, abre el archivo numerado de la carpeta `adjuntos`. Comprueba el PDF o QR en modo avión, con el wifi apagado.
4. Si ves **Actualizar copia**, descarga y verifica la nueva antes de borrar la antigua. Los archivos que ya has descargado permanecen en tu dispositivo aunque se retire tu acceso al viaje.

## Qué comprueba el aviso de la descarga

**Hoy**, **Modo aeropuerto** y el diálogo de descarga muestran cuándo se generó el último ZIP de la agenda o HTML en ese navegador, en la zona del viaje. El resumen permite consultar los billetes elegidos mientras coincide la versión. El PDF para imprimir y el ZIP de datos JSON se gestionan aparte.

La fecha indica que el servidor generó el archivo. Si cancelas la descarga, borras el fichero o mueves la carpeta, TripPanel no puede comprobarlo. En una pestaña sin conexión, el estado corresponde a la última sincronización.

Los cambios en reservas, ubicaciones, billetes visibles, conexiones, preparativos e itinerario por confirmar invalidan el resumen. Esto incluye sustituir un billete por otro con el mismo nombre. Tras un cambio se oculta la lista anterior para evitar atribuir sus posiciones a otros documentos. Las propuestas sin aprobar no modifican el horario. Si cambias mapas, ideas, notas, costes u otros extras, vuelve a descargar la copia.

## Privacidad de las descargas

La descarga nativa evita cargar en JavaScript una copia adicional de todos los archivos. El servidor confirma la generación mediante un acuse temporal `tp_copy`, ligado a la petición y con caducidad de 60 segundos. El navegador lo consume y conserva en `localStorage` la fecha, formato, posiciones de los billetes y huellas SHA-256 de la combinación de viaje y viajero y de la agenda autorizada. El registro local no contiene archivos, nombres, localizadores, identificadores de documentos ni credenciales. Si bloqueas el almacenamiento, cierras la página antes del acuse o borras los datos del sitio, puede faltar el aviso.

**Hoy** se mantiene en memoria mientras la pestaña sigue abierta. Para reabrir el viaje sin cobertura, prepara la copia en el dispositivo o lleva los archivos descargados. Una descarga anterior a la incorporación de las ubicaciones al control de versiones puede mostrar **Actualizar copia** una vez aunque el mapa no haya cambiado.

## Pruebas reproducibles

Con las dependencias de pruebas de TripPanel y los navegadores de Playwright instalados, ejecuta desde la raíz del repositorio

```sh
npm run build:web
npm run test:unit
go test ./internal/domain -run 'Test(Booking|Offline|Device)'
go test ./internal/domain -count=1 -run '^TestAccountBrowser$' -args node tests/account_device_browser.cjs
go run ./cmd/webcheck device_browser.cjs device_library_browser.cjs map_recovery_browser.cjs
TRIPPANEL_BROWSER=webkit go run ./cmd/webcheck device_browser.cjs device_library_browser.cjs map_recovery_browser.cjs
go run ./cmd/webcheck airport_browser.cjs today_offline_browser.cjs booking_documents_browser.cjs
TRIPPANEL_BROWSER=webkit TRIPPANEL_AIRPORT_BROWSER=webkit TRIPPANEL_TODAY_BROWSER=webkit \
  go run ./cmd/webcheck airport_browser.cjs today_offline_browser.cjs booking_documents_browser.cjs
```

El recorrido de aeropuerto usa español e inglés, pantalla de 320 px y datos ficticios. Cubre la generación interrumpida, la solicitud de cancelación, la sustitución sin cambiar de nombre y la apertura del QR de prueba de un ZIP extraído sin peticiones de red. En el visor sin scripts comprueba que se ve la ruta del PDF. Se abrieron ambas versiones desde Archivos en [iOS simulado](ios-v0.10.0.md) con el servidor detenido y en [Android emulado](android-v0.10.0.md) en modo avión. Quedan las [pruebas físicas y con personas](aceptacion-v0.10.0.md#validación-externa-pendiente).
