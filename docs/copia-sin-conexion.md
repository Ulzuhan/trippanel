# Billetes sin cobertura en TripPanel 0.10.0

## Antes de salir

1. En **Hoy**, comprueba la hora, el tramo y los viajeros. Primero aparecen los documentos de la versión vigente y, dentro de esa versión, los privados antes que los compartidos. Si dos QR se llaman igual, comprueba quién puede ver cada uno. Abre el documento y contrasta el nombre y la fecha impresos. Solo el billete acredita al titular.
2. En **Guardar copia**, elige los documentos que necesitas. Cada descarga empieza con los billetes desmarcados. Las instrucciones privadas de recogida y devolución se incluyen solo si las eliges en **Opciones de la copia y otros formatos**.
3. Guarda el ZIP en almacenamiento local, extráelo y conserva la carpeta completa. El nombre de la descarga incluye la fecha y la hora UTC de generación, por ejemplo `viaje-sin-conexion-20261213-120058Z.zip`. Dentro, la agenda indica la hora en la zona del viaje. Abre `viaje.html` o `trip.html`. Si el visor bloquea enlaces, abre el archivo numerado de la carpeta `adjuntos`. Comprueba el PDF o QR en modo avión, con el wifi apagado.
4. Si ves **Actualizar copia**, descarga y verifica la nueva antes de borrar la antigua. Los archivos que ya has descargado permanecen en tu dispositivo aunque se retire tu acceso al viaje.

## Qué comprueba el aviso

**Hoy**, **Modo aeropuerto** y el diálogo de descarga muestran cuándo se generó el último ZIP de la agenda o HTML en ese navegador, en la zona del viaje. El resumen permite consultar los billetes elegidos mientras coincide la versión. El PDF para imprimir y el ZIP de datos JSON se gestionan aparte.

La fecha indica que el servidor generó el archivo. Si cancelas la descarga, borras el fichero o mueves la carpeta, TripPanel no puede comprobarlo. En una pestaña sin conexión, el estado corresponde a la última sincronización.

Los cambios en reservas, billetes visibles, conexiones, preparativos e itinerario por confirmar invalidan el resumen. Esto incluye sustituir un billete por otro con el mismo nombre. Tras un cambio se oculta la lista anterior para evitar atribuir sus posiciones a otros documentos. Las propuestas sin aprobar no modifican el horario. Si cambias mapas, ideas, notas, costes u otros extras, vuelve a descargar la copia.

## Privacidad y almacenamiento

La descarga nativa evita cargar en JavaScript una copia adicional de todos los archivos. El servidor confirma la generación mediante un acuse temporal `tp_copy`, ligado a la petición y con caducidad de 60 segundos. El navegador lo consume y conserva en `localStorage` la fecha, formato, posiciones de los billetes y huellas SHA-256 de la combinación de viaje y viajero y de la agenda autorizada. El registro local no contiene archivos, nombres, localizadores, identificadores de documentos ni credenciales. Si bloqueas el almacenamiento, cierras la página antes del acuse o borras los datos del sitio, puede faltar el aviso.

Se mantiene **Hoy** en memoria mientras la pestaña sigue abierta. Para abrir billetes tras cerrar el navegador se utiliza la copia descargada. Una caché integrada permanente dejaría datos privados en dispositivos compartidos y necesitaría separar perfiles, controlar el acceso sin red, limitar el espacio y ofrecer borrado local. Se ha aplazado esa opción.

## Pruebas reproducibles

Con las dependencias de pruebas de TripPanel y los navegadores de Playwright instalados, ejecuta desde la raíz del repositorio

```sh
python3 -m unittest discover -s tests -p test_booking_documents.py
python3 tests/web_browser.py airport_browser.cjs today_offline_browser.cjs booking_documents_browser.cjs
TRIPPANEL_BROWSER=webkit TRIPPANEL_AIRPORT_BROWSER=webkit TRIPPANEL_TODAY_BROWSER=webkit \
  python3 tests/web_browser.py airport_browser.cjs today_offline_browser.cjs booking_documents_browser.cjs
```

El recorrido de aeropuerto usa español e inglés, pantalla de 320 px y datos ficticios. Cubre la generación interrumpida, la solicitud de cancelación, la sustitución sin cambiar de nombre y la apertura del QR de prueba de un ZIP extraído sin peticiones de red. En el visor sin scripts comprueba que se ve la ruta del PDF. Se abrieron ambas versiones desde Archivos en [iOS simulado](ios-v0.10.0.md) con el servidor detenido y en [Android emulado](android-v0.10.0.md) en modo avión. Quedan las [pruebas físicas y con personas](aceptacion-v0.10.0.md#validación-externa-pendiente).
