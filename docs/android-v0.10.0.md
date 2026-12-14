# Android · Copia del viaje en modo avión

El 13 de diciembre de 2026 se abrieron sin red las dos agendas, los dos PDF y los dos QR descargados en Chrome para Android. Se repitió la prueba en un emulador nuevo tras corregir el nombre del ZIP y la fecha interna de `viaje.html`. Ambos ensayos corresponden a la candidata local de la rama `feat/v0.10.0-asistentes` sobre `e343011`.

## Entorno y resultados

Pixel 7 virtual, Android 15 API 35 Google APIs ARM64, Chrome 124.0.6367.219, 412 × 783 píxeles CSS. Se usó una base temporal, dos sesiones independientes con datos ficticios y Playwright por CDP sobre Chrome del emulador. Las altas y sustituciones se hicieron por API local. Las descargas se iniciaron en la interfaz del viaje y terminaron en Descargas de Android.

| Comprobación | Copia inicial | Copia actualizada |
| --- | --- | --- |
| ZIP de la segunda ejecución, hora UTC en el nombre | `viaje-sin-conexion-20261213-122926Z.zip` | `viaje-sin-conexion-20261213-122928Z.zip` |
| Fecha de la entrada HTML del ZIP, hora local del servidor de ensayo | 13/12/2026 13:29:26 | 13/12/2026 13:29:28 |
| Salida de Puerto Azul a Isla, 5 de marzo de 2027, agenda abierta en Chrome | 09:50 UTC | 10:40 UTC |
| PDF en el visor del sistema | Alex, 09:50 UTC | Alex, 10:40 UTC |
| QR decodificado desde la captura del visor | `FERRY-TEST-0950` | `FERRY-TEST-1040` |
| SHA-256 del PDF, primeros 16 caracteres | `9c65b05d40c9b3cb` | `b84cfae5b8c080aa` |
| SHA-256 del PNG, primeros 16 caracteres | `58be47ca27cf0648` | `be588d046f945120` |

Cada ZIP contenía solo `viaje.html`, `adjuntos/0001.pdf` y `adjuntos/0002.png`. Ambos adjuntos coincidían byte a byte con sus originales. La agenda renovada ya no incluía la salida anterior. Se comprobó el contenido con `pdftotext` y ZXing-C++ en el equipo de pruebas tras extraer los archivos en Android. Las huellas de la tabla identifican este ensayo y pueden variar al regenerar los documentos.

## Cómo repetir el recorrido con la versión 0.11.0

La tabla anterior corresponde al ensayo de 0.10.0. El [laboratorio móvil en Go](../cmd/mobilecheck/main.go) utiliza el mismo escenario que [iOS](ios-v0.10.0.md). Sam abre su billete de Cebú a Bohol y el QR `TEST-TP-010`. Al cambiar la salida se sustituye el PDF y se mantiene el QR para comprobar la advertencia de documento anterior.

1. Con las dependencias del proyecto y `pango-view` instalados, ejecutar desde la raíz `npm ci`, `npm run build:web` y `go run ./cmd/mobilecheck --port 8766`. Se crea una base temporal aislada sin servicios externos. Para comprobar también los permisos y la integridad de los ZIP con dos sesiones HTTP locales, ejecutar por separado `go run ./cmd/mobilecheck --self-test`.
2. Preparar un emulador de pruebas con Chrome y un visor de archivos. Sustituir `emulator-5618` por su identificador. Ejecutar `adb -s emulator-5618 reverse tcp:8766 tcp:8766` y abrir en Chrome la primera URL que imprime el laboratorio. Aceptar la invitación como Sam.
3. En **Hoy → Guardar copia**, comprobar que no aparece `privado-Alex.pdf`. Marcar primero `billete-Sam.pdf` y después `embarque.png`. Pulsar **Guardar agenda y billetes (ZIP)** y esperar a que Chrome termine de descargar el archivo.
4. Copiar el ZIP al equipo de pruebas con `adb -s emulator-5618 pull /sdcard/Download/NOMBRE.zip primera.zip`, sustituyendo el nombre de la descarga. Introducir la ruta de `primera.zip` en la terminal del laboratorio. Debe aparecer `Copia verificada 09:50`. El servidor aprueba el cambio de horario y sustituye el PDF.
5. Abrir en Chrome la segunda URL del laboratorio. Comprobar el aviso de copia obsoleta, pulsar **Actualizar copia** y seleccionar en el mismo orden el PDF y el QR marcado como anterior. Repetir la descarga y la comprobación con `segunda.zip`. Debe aparecer `Copia verificada 10:40` y detenerse el servidor.
6. Cerrar Chrome y retirar el enlace con `adb -s emulator-5618 reverse --remove tcp:8766`. Activar el modo avión en el emulador, apagar wifi y datos y extraer cada ZIP en una carpeta diferente de Descargas.
7. Abrir cada `viaje.html` desde Archivos con Chrome, localizar los números de los adjuntos y abrirlos desde Archivos. Comprobar los dos horarios de Sam, la legibilidad del mismo QR y la advertencia en la segunda agenda.

## Límites

Ambas copias se descargaron antes del corte de red y se abrieron después. El aviso de obsolescencia apareció al modificar el horario, antes de sustituir los documentos. En la segunda ejecución se abrieron los archivos extraídos mediante sus identificadores en el índice de medios de Android. Se verificaron las dos horas visibles en Chrome y el visor PDF. Los dos QR se decodificaron también desde las capturas de pantalla. Quedan la extracción manual y la reconexión entre descargas en teléfono físico. La prueba cubre copias guardadas. Para arrancar la web desde cero hace falta red.
