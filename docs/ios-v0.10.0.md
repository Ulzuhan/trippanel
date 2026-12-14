# Safari y Archivos en iOS · TripPanel 0.10.0

El 13 de diciembre de 2026 se probaron dos descargas consecutivas en Safari de un iPhone 17 **simulado** con iOS 26.5 (23F77), Xcode 27.2 y datos ficticios. Se usaron `simctl` y XCUITest para manejar Safari, Archivos y Vista Previa. El servidor de desarrollo solo escuchaba en la interfaz local. Se detuvo antes de extraer y abrir las copias.

## Resultado de la repetición tras corregir la fecha

En el primer ensayo, Archivos mostraba 01/01/1980 en `viaje.html`. Se corrigió la fecha interna de la entrada ZIP y se añadió al nombre del archivo la fecha y hora UTC de la descarga desde la interfaz. Tras repetir el recorrido, Archivos mostraba las 13:00 locales en el HTML de la segunda copia. La agenda indicaba la hora de generación en la zona del viaje, las 20:00 en Manila.

| Comprobación | Primera copia | Segunda copia |
| --- | --- | --- |
| Descarga confirmada en Safari | `viaje-sin-conexion-20261213-120018Z.zip` | `viaje-sin-conexion-20261213-120058Z.zip` |
| Agenda abierta desde Archivos | Cebú → Bohol a las 09:50 | Cebú → Bohol a las 10:40 |
| `adjuntos/0001.pdf` en Vista Previa | Sam · 09:50 | Sam · 10:40 |
| SHA-256 del PDF, primeros 16 caracteres | `35e1e529b3981b4e` | `1c5c26edb29e44ae` |
| `adjuntos/0002.png` en Vista Previa | QR legible | Mismo QR, marcado como anterior al cambio en la agenda |
| QR decodificado con Vision sobre la captura | `TEST-TP-010` | `TEST-TP-010` |

Sam entró mediante una invitación de lectura. **Hoy** identificaba a Alex y Sam como viajeros del tramo. Solo ofrecía a Sam el PDF y el QR compartidos con él. La selección de la copia excluía `privado-Alex.pdf`. Cada ZIP contenía exactamente la agenda y los dos adjuntos seleccionados. Se compararon los bytes con los originales del laboratorio y con los ficheros extraídos por Archivos. El QR tenía el mismo SHA-256 en las dos versiones, con prefijo `f6e8dbc5ed610750`.

Tras aprobar el cambio de salida y sustituir el PDF conservando su nombre, **Hoy** y el diálogo mostraron «La agenda o los billetes han cambiado. Descarga una copia nueva». El botón pasó a **Actualizar copia**. La advertencia «Anterior al cambio» correspondía al QR conservado. La primera copia seguía disponible con el horario antiguo.

## Cómo repetir el recorrido con la versión 0.11.0

El [laboratorio móvil en Go](../cmd/mobilecheck/main.go) genera los PDF con `pango-view` y conserva el QR de prueba `TEST-TP-010`. Requiere las dependencias de compilación del proyecto y Pango. Desde la raíz, prepara la interfaz con `npm ci` y `npm run build:web`. Puedes ejecutar `go run ./cmd/mobilecheck --self-test` para verificar las dos copias por HTTP con dos sesiones independientes. Esta comprobación deja pendiente la interacción con Safari y Archivos.

1. Prepara un simulador nuevo con descargas locales en **En mi iPhone**. Ejecuta `go run ./cmd/mobilecheck`. Se crea un viaje con datos ficticios en una base temporal, se abre un puerto en la interfaz local y se muestran una invitación, la URL del viaje y las huellas de los archivos de prueba.
2. Abre la primera URL en Safari del simulador, por ejemplo con `xcrun simctl openurl "$UDID" "$INVITACION"`, usando el identificador del simulador de pruebas. Comprueba el tramo y la ausencia del PDF de Alex. En **Hoy → Guardar copia** marca primero `billete-Sam.pdf` y después `embarque.png`. Pulsa **Guardar agenda y billetes (ZIP)** y confirma la descarga de Safari.
3. En la terminal del laboratorio introduce la ruta local completa del primer ZIP, sin comillas, y pulsa Intro. Si omites la ruta, el laboratorio continúa sin verificar el archivo. Para localizar las descargas del simulador de pruebas desde otra terminal, sustituye `UDID` por su identificador y ejecuta

   ```sh
   find "$HOME/Library/Developer/CoreSimulator/Devices/$UDID/data/Containers/Shared/AppGroup" \
     -path '*/File Provider Storage/Downloads/viaje-sin-conexion-*.zip'
   ```

4. El laboratorio aprueba una propuesta de cambio y sustituye el PDF. Vuelve a abrir el viaje con la segunda URL, comprueba el aviso y repite la descarga desde **Actualizar copia**. Incluye el QR anterior a propósito para verificar su advertencia. Introduce la ruta del segundo ZIP y pulsa Intro para terminar el servidor. Con ambas rutas, el laboratorio debe emitir `Copia verificada 09:50` y `Copia verificada 10:40`.
5. En **Archivos → Descargas** toca cada ZIP para extraerlo. Abre la agenda, que puede aparecer como **viaje** sin extensión. En cada carpeta abre los ficheros numerados desde **adjuntos** y contrasta nombre, hora y QR con la tabla. Los nombres de descarga y las huellas del PDF pueden variar en otra ejecución.

## Alcance y límites

Se comprobó la apertura desde almacenamiento local tras detener el servidor. **Quedan pendientes un iPhone físico en modo avión con wifi desactivado, VoiceOver, lectura por una cámara independiente y la prueba con personas.** No se alteró la red del Mac. La prueba cubre la interfaz en español, una invitación local y un tramo compartido. Se abrió cada archivo desde su carpeta, sin asumir que el visor HTML de iOS ejecute scripts o siga enlaces a otros archivos. Véase también [Billetes sin cobertura](copia-sin-conexion.md).
