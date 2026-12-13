# Android · Copia del viaje en modo avión

El 13 de diciembre de 2026 se abrieron sin red las dos agendas, los dos PDF y los dos QR descargados en Chrome para Android. Se repitió la prueba en un emulador nuevo tras corregir el nombre del ZIP y la fecha interna de `viaje.html`. Ambos ensayos corresponden a la candidata local de la rama `feat/v0.10.0-asistentes` sobre `382daaa`.

## Entorno y resultados

Pixel 7 virtual, Android 15 API 35 Google APIs ARM64, Chrome 124.0.6367.219, 412 × 783 píxeles CSS. Se usó una base temporal de [web_browser.py](../tests/web_browser.py), dos sesiones independientes con datos ficticios y Playwright por CDP sobre Chrome del emulador. Las altas y sustituciones se hicieron por API local. Las descargas se iniciaron en la interfaz del viaje y terminaron en Descargas de Android.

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

## Cómo repetirlo

1. Usar un emulador desechable con Chrome y los visores de archivos. Desde la raíz, en un entorno local sin integraciones externas, iniciar `python3 server.py --port 8766 --db "$(mktemp -d)/viaje.sqlite3"`. Abrir `http://127.0.0.1:8766/?lang=es` en el emulador tras enlazar el puerto con `adb -s emulator-5618 reverse tcp:8766 tcp:8766`. Sustituir el identificador por el del emulador de prueba.
2. Crear un viaje como Alex en UTC e invitar a Sam como colaborador en otra sesión. Añadir a ambos al ferry de la tabla con llegada a las 11:50. Cada persona adjunta un PDF privado con su nombre y la hora. Alex añade además `QR.png` con el primer texto de la tabla y lo comparte con Sam.
3. Comprobar que cada sesión solo ve su PDF y el QR compartido. En ambas versiones se recibió HTTP 404 al pedir el PDF privado ajeno directamente y al combinarlo con el QR permitido en `offline.zip`, en las dos direcciones. El contrato de privacidad se puede repetir con `python3 -m unittest discover -s tests -p test_booking_documents.py`.
4. En Chrome como Alex, pulsar **Guardar copia**. Deben aparecer dos casillas vacías. Elegir ambas y pulsar **Guardar agenda y billetes (ZIP)**. Comprobar el resumen con fecha, zona y dos billetes. Verificar que el ZIP terminó de descargarse y moverlo a una carpeta propia sin depender del nombre generado.
5. Aprobar el cambio a las 10:40 y recargar. Se mostró **Actualizar copia** con el aviso de obsolescencia. Sustituir el PDF de Alex y el QR por los de las 10:40 conservando nombres y permisos. Recargar, comprobar que las casillas vuelven a estar vacías y repetir la selección y la descarga en una carpeta distinta. El aviso desapareció al generarse la nueva copia.
6. Cerrar Chrome, retirar el enlace con `adb -s emulator-5618 reverse --remove tcp:8766` y detener el servidor. Activar el modo avión en el emulador y apagar wifi y datos. Antes y después de abrir las copias, Android indicó `airplane-mode enabled`, `Wifi is disabled`, datos móviles a cero y `Active default network: none`.
7. Extraer cada ZIP en su carpeta. En el ensayo se usó `unzip` dentro de Android y se solicitó la indexación de los archivos para que aparecieran en Descargas. Abrir cada `viaje.html` desde Archivos con Chrome, localizar los números de los adjuntos en la agenda y abrirlos desde Archivos. Comprobar hora, titular y QR según la tabla. Apagar y retirar el emulador al terminar.

## Límites

Ambas copias se descargaron antes del corte de red y se abrieron después. El aviso de obsolescencia apareció al modificar el horario, antes de sustituir los documentos. En la segunda ejecución se abrieron los archivos extraídos mediante sus identificadores en el índice de medios de Android. Se verificaron las dos horas visibles en Chrome y el visor PDF. Los dos QR se decodificaron también desde las capturas de pantalla. Quedan la extracción manual y la reconexión entre descargas en teléfono físico. La prueba cubre copias guardadas. Para arrancar la web desde cero hace falta red.
