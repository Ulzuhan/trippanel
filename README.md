# TripPanel · KaiCorp Labs

**Cada persona reserva por su cuenta. Todo el grupo consulta el mismo plan.**

TripPanel es una aplicación propia para reunir reservas y revisar cambios de horario. Puedes ejecutarla en local o autoalojarla con inicio de sesión mediante Account. Guarda viajes, billetes, permisos e historial en SQLite. La interfaz web y el servidor se distribuyen juntos. [Abrir TripPanel en KaiCorp Labs](https://trippanel.kaicorplabs.com/).

KaiCorp Labs distribuye el código propio de TripPanel bajo la licencia MIT. La imagen incluye su texto en `/app/LICENSE`. Leaflet conserva su propia licencia. Las tipografías Sofia Sans y Sofia Sans Extra Condensed se sirven desde la propia aplicación con la licencia SIL Open Font 1.1. El extracto de terminales y sus contornos proceden de OpenStreetMap y se distribuyen con ODbL 1.0. [Licencia MIT de TripPanel](LICENSE) · [Licencia de Leaflet](web/vendor/leaflet/LICENSE) · [Licencia de las tipografías](web/fonts/OFL.txt) · [Datos y atribución de OpenStreetMap](https://www.openstreetmap.org/copyright)

## Arrancar

La distribución incluye el [aviso de licencia de React, React DOM y Scheduler](web/vendor/react/LICENSE) y la licencia de Go en `/app/GO-LICENSE`.

TripPanel usa React con TypeScript y un servidor Go que gestiona también reservas, cuentas, asistentes y SQLite. Para compilar necesitas Node.js 22.13 o posterior, npm y Go 1.27.4 o posterior. Ejecuta el binario desde la raíz del repositorio para que encuentre los recursos web y los ejemplos.

La imagen ya incluye las utilidades de documentos, las fuentes y los datos de zonas horarias. En Debian o Ubuntu, para ejecutar la aplicación completa desde el código fuente instala `tzdata ca-certificates openssl poppler-utils pango1.0-tools fonts-dejavu-core fonts-noto-cjk tesseract-ocr tesseract-ocr-eng tesseract-ocr-spa`.

```sh
npm ci --ignore-scripts
npm run build
npm start
```

`npm run dev` recompila la interfaz y arranca el servidor Go desde el código fuente. Vite genera la aplicación, el consentimiento, la guía, la exportación HTML, el visor de viajes sin conexión y el service worker que comparte con los avisos. Los archivos compilados en `web/` son locales. Ejecuta `npm run build:web` cuando cambies un componente. El servidor Go carga los recursos al arrancar, así que reinícialo para ver la nueva compilación.

Abre [TripPanel en tu equipo](http://127.0.0.1:8765). Puedes elegir otro puerto o archivo de datos con `--port` y `--db`. Por defecto la base está en `.data/trippanel.sqlite3`. El servidor de desarrollo escucha en loopback. La sesión se identifica por una cookie de este navegador. Para probar invitaciones usa otro perfil en el mismo equipo.

## Ejecutar con Podman o Docker

Este ejemplo usa la [imagen de retorno de v0.11.0](https://github.com/Ulzuhan/trippanel/tree/v0.11.0) para ARM64 y AMD64 por su digest verificado, con un volumen persistente, 384 MiB de RAM y el puerto 8766 en loopback. La guía de conexión personal requiere v0.12.0 o posterior.

```sh
imagen=ghcr.io/ulzuhan/trippanel@sha256:a6ef8d3aeb62b69c40390c2fa917727a8bb8909de5c9760ea8969d6bd3c2e506
podman volume create trippanel-data
podman run --name trippanel --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --memory=384m --memory-swap=384m --pids-limit=120 \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=96m -v trippanel-data:/data \
  -p 127.0.0.1:8766:8765 "$imagen"
```

Para probar cambios desde el código fuente, construye la imagen con `podman build -t localhost/trippanel:local .` y usa `localhost/trippanel:local` como valor de `imagen`.

Abre [la instalación local en el contenedor](http://127.0.0.1:8766). El proceso usa UID/GID 1001, escribe en `/data` y extrae documentos con Poppler y Tesseract en español e inglés. Puedes sustituir `podman` por `docker`. La sonda HTTP es `/healthz`. La imagen incluye el cliente OIDC de Account. Para alojarla bajo HTTPS, configura el emisor, el cliente confidencial y el grupo de acceso antes de abrir la ruta pública. [Configuración de Account](docs/autoalojamiento.md)

Tras el primer arranque, una instalación con datos persistentes puede fijar `TRIPPANEL_REQUIRE_EXISTING_DB=1`. Así, si al reiniciar falta la base, el servicio se detiene antes de aceptar viajeros. [Comprobar el volumen y la sonda de salud](docs/autoalojamiento.md)

## Probarlo en cinco minutos

1. Pulsa **Abrir viaje de ejemplo** para cargar Filipinas. **Hoy** muestra tu siguiente tramo y **Viaje** permite alternar entre tus reservas y las del grupo.
2. En **Cambios**, recibe los tres primeros mensajes y aprueba el cambio confirmado por la compañía. Alex, Sam y Rai pasan a las 13:00 y Luz conserva las 15:40. Recibe el cuarto mensaje para revisar el horario contradictorio.
3. En **Compartir → Ver qué se compartirá**, revisa los horarios que verá un invitado. Solo tú puedes abrir esa vista previa. **Crear enlace de lectura** activa el resumen y el calendario ICS. Ambos se pueden revocar. Para llevar el viaje sin conexión, usa **Guardar copia** y elige los billetes que incluirá el archivo descargado.
4. En **Añadir reserva → Importar reservas**, elige un PDF, PNG o JPEG y pulsa **Preparar importación**. Contrasta el texto con los campos sugeridos, corrige lo que falte y elige los viajeros antes de confirmar. El original queda accesible al aportante y a los viajeros seleccionados.
5. Con **Crear viaje** puedes empezar desde cero, invitar personas con distintos permisos, añadir transporte, estancias, restaurantes y actividades, añadir documentos individuales o compartidos y proponer correcciones o cancelaciones.

El buzón de ejemplo permite repetir el ensayo con los cuatro mensajes ficticios. Para aportar tus propios mensajes, abre **Cambios → Abrir bandeja**. En una instalación con Account, **Crear viaje** inicia el acceso y devuelve al formulario. Una invitación continúa en el mismo navegador después del consentimiento. La demo pública de lectura en `/demo` recorre los cuatro mensajes de Filipinas sin abrir una cuenta.

### Gestionar el acceso a un viaje

Si creaste el viaje, abre **Compartir → Gestionar accesos**. Puedes anular una invitación pendiente, retirar el acceso de una persona o devolvérselo a la misma cuenta. Se conservan sus aportaciones y su historial. Esto solo afecta al viaje seleccionado.

Al retirar el acceso, la persona y sus asistentes pierden el acceso al viaje. Al devolverlo, recupera las reservas y los documentos que sigan asignados. Sus asistentes generales vuelven a ver el viaje. Para recibir avisos o conectar un asistente exclusivo de ese viaje tendrá que configurarlos de nuevo.

El enlace público y el calendario ICS se revocan juntos desde **Compartir**, por separado de los accesos personales. Una copia descargada sigue en el dispositivo de quien la guardó.

### Encontrar un billete desde Hoy

Al crear un viaje, pulsa **Importar mi primera reserva** para revisar el archivo o **Añadir reserva** para escribir los datos. Para el alta manual se propone el día elegido en la agenda, el inicio del viaje si aún no ha empezado o la fecha actual en la zona del viaje. Los documentos mantienen su propia fecha. Con reservas asignadas, **Hoy** muestra el siguiente hito en la hora del viaje. Abre el billete directamente en la tarjeta. Si necesitas otro, pulsa **Modo aeropuerto** y elige el documento por tramo, hora y nombre. Si indica que es anterior al cambio, confirma su validez con el operador. El visor lo proporciona el dispositivo.

**Guardar copia** prepara un archivo personal. Antes de viajar, comprueba la fecha y los documentos seleccionados. Después de un cambio, descarga una copia nueva. [Qué se ha probado en TripPanel 0.10.0](docs/aceptacion-v0.10.0.md)

## Consultar el viaje y los billetes

**Hoy** reúne el siguiente tramo, el acceso al billete y la agenda del día. En **Ver cálculo** puedes contrastar la llegada, el traslado y el cierre de equipaje. Cuando falta la estimación o la hora de cierre, comprueba ese dato con el operador antes de dar por viable la conexión. Cada terminal y aeropuerto puede tener un horario local distinto al del viaje.

En **Viaje**, elige un día y alterna entre tus reservas, el grupo y el mapa. Al abrir una reserva a la que tienes acceso privado, si eres titular del viaje puedes anotar **Reservado por**. Solo tú puedes consultar esa anotación en la aplicación. La autoría original, los viajeros y los permisos del archivo se mantienen.

En **Cambios**, compara lo confirmado con la propuesta y revisa la fuente antes de decidir. El cambio afecta a la reserva indicada, incluso cuando otra persona tiene el mismo número de vuelo en una reserva aparte. La confirmación actualiza TripPanel. Para modificar la reserva con el operador, contacta con él. Si la versión sigue vigente y no hay otra propuesta pendiente, un revisor puede deshacer un cambio de horario compatible o reabrir una propuesta descartada. El historial conserva las decisiones.

En **Billetes**, busca por trayecto, número de servicio o nombre de archivo. Cada persona ve los documentos que puede abrir y los tramos en los que aún le falta un billete. Al aprobar un cambio, el documento anterior conserva su horario y queda marcado como anterior. Si TripPanel no puede reconstruir el horario de emisión, muestra una advertencia. El archivo original no se modifica.

## Cambiar el idioma de TripPanel

La interfaz se abre en español. Puedes elegir español, inglés, francés o alemán en la cabecera. TripPanel conserva el viaje, el día y la vista al cambiar de idioma. Puedes abrir la portada o la demo pública con `?lang=es`, `?lang=en`, `?lang=fr` o `?lang=de`. La elección se guarda un año en este navegador con la cookie `tp_lang`. TripPanel no consulta el idioma del navegador.

En `/demo` puedes recorrer los cinco pasos del viaje de ejemplo sin iniciar sesión. En una instalación local sin Account, el botón **Abrir viaje de ejemplo** crea una copia interactiva en tu sesión local.

La copia sin conexión y el PDF del itinerario salen en tu idioma, y también el calendario que copias desde **Compartir**. Quien abre el resumen compartido lo ve en su idioma y puede cambiarlo en la propia página. Los avisos por correo y en el dispositivo llegan en el idioma de quien los activó. Los nombres, lugares y notas del viaje aparecen tal como se escribieron. La guía de pasajeros de Filipinas y los mensajes a asistentes por MCP siguen en español.

Los mensajes se escriben en español. Los catálogos de la interfaz están en [inglés](src/en.json), [francés](src/fr.json) y [alemán](src/de.json). El servidor tiene [inglés](internal/domain/translations.json), [francés](internal/domain/fr.json) y [alemán](internal/domain/de.json). Las [pruebas de traducción](tests/i18n.test.cjs) comprueban las claves y variables. El [recorrido de idiomas](tests/locale_browser.cjs) comprueba la navegación.

## Calcular un traslado en coche

En **Estimar traslado**, el viajero puede guardar un intervalo con su fuente. Si la conexión tiene ambas coordenadas y el operador ha configurado OSRM, **Calcular en coche con el motor de rutas** consulta el grafo privado. La respuesta incluye distancia, minutos de conducción y región o edición del mapa. **Usar este tiempo** rellena los minutos para que el viajero los revise y guarde. Los horarios de las reservas y el calendario conservan su identidad. [Configuración de OSRM](docs/autoalojamiento.md)

La imagen de rutas es opcional. Comprueba su versión y la edición del mapa antes de habilitarla.

## Corregir o cancelar una reserva

Abre **Reservas y billetes**, elige el tramo y pulsa **Corregir o cancelar**. Puedes proponer un cambio de lugar, horario, número de vuelo o tren, andén, terminal, muelle o barco. Indica el motivo y pulsa **Guardar propuesta**. En **Cambios**, un revisor con acceso a la reserva compara los datos y ve a quién afectará la corrección. Puede aprobarla o rechazarla.

Para retirar el tramo, elige **Proponer cancelación**. El revisor comprueba la fecha, el servicio y los viajeros y pulsa **Cancelar solo en TripPanel**. El tramo sale de la agenda, de los recordatorios y de las próximas descargas. El historial queda en **Cambios**. Las copias ya descargadas conservan la información anterior. Contacta con el proveedor para cualquier gestión real de la reserva o del reembolso.

Al guardar una reserva, TripPanel compara cada tramo con los que puedes consultar en privado. Si coinciden el localizador, el tipo, la fecha, el trayecto y los viajeros, puedes revisar la reserva existente. Dos vuelos o trenes con números confirmados distintos se guardan por separado. Si hay una coincidencia, todos los tramos nuevos quedan pendientes de tu decisión. Vuelve al formulario para corregirlos o confirma que se trata de otra reserva para guardarlos juntos. [Pruebas y retorno de versión](docs/reversion-reservas.md)

## Agenda, mapa e ideas

Si la instalación tiene habilitada la [integración con TabUp](docs/tabup.md), puedes revisar y repartir tus costes de grupo sin compartir el billete.

En **Viaje → Más** encontrarás costes, notas y grupo. Al añadir una reserva puedes escribir los datos, importar archivos o pegar la confirmación. Al abrir una reserva verás el horario, los billetes y el margen de conexión. Despliega la información de la reserva para consultar los datos de origen y las notas privadas.

La búsqueda de ubicaciones usa un catálogo estático local. Las coincidencias inequívocas por nombre, código IATA o nombre y país (por ejemplo, Madrid, ES) se muestran como referencias aproximadas. No identifican la puerta, el muelle exacto ni la entrada del hotel. Un punto guardado o retirado manualmente tiene prioridad. El buscador funciona sin enviar las consultas a terceros. La capa de calles sigue siendo opcional.

El catálogo `web/places.tsv` combina una selección de ciudades y nombres alternativos de [GeoNames](https://www.geonames.org/export/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), aeropuertos con código IATA de [OurAirports](https://ourairports.com/data/) y puertos de [NGA World Port Index](https://msi.nga.mil/Publications/WPI). Se seleccionaron campos, se normalizaron nombres y códigos de país y se redondearon coordenadas para la búsqueda local.

Abre **Mis viajes** desde la marca TripPanel o el selector superior. Las portadas son ilustraciones generadas en el dispositivo. Pulsa el título para abrir **Hoy**. En **Viaje**, el número de la agenda centra la parada y **Ir a la agenda** devuelve el foco a la reserva. Cuando varias paradas comparten ubicación, el índice bajo el mapa te permite elegir una de ellas por fecha y hora.

En **Viaje → Reservas**, busca por destino, viajero, proveedor, número de vuelo o tren, andén o localizador. Puedes combinar la búsqueda con un tipo de reserva, un viajero y **Solo con billete disponible**. La lista cubre todo el viaje. El navegador filtra la información autorizada y conserva la búsqueda al volver del detalle. Desde cada reserva puedes descargar el original permitido y consultar sus cambios. Si el horario ya cambió, el enlace identifica el billete anterior.

En **Viaje** selecciona un día y alterna **Mis reservas** y **Todo el grupo**. En **Todo el grupo**, cada persona tiene una columna y un punto marca las reservas en las que viaja. En pantallas estrechas los nombres van bajo cada reserva. Las llegadas nocturnas aparecen en el día de destino. En el móvil, **Mostrar mapa** abre las paradas del mismo filtro. Los puntos numerados indican lugares y las líneas unen los extremos conocidos de una reserva. Puedes centrar un punto y acercar la vista. Pulsa el mapa para colocar una parada o una idea. Usa **Ajustar en el mapa** para buscar un lugar o arrastrar el marcador. **Editar coordenadas** permite ajustar números a mano. Los cambios se aplican al guardar. Las coordenadas precisas están limitadas a las personas con acceso a esa reserva.

**Ideas → Nueva idea** guarda un lugar, un día y una nota. Las coordenadas son opcionales. La idea es privada hasta que su autor marca **Compartir con todo el grupo**. Los enlaces públicos, los calendarios y los avisos solo usan reservas confirmadas.

En **Viaje → Ideas → Todas las ideas visibles**, cada persona con permiso de aportación o revisión puede elegir **Me apunto** o **Paso** en un plan compartido. **Sin votar** retira su respuesta. El grupo ve los dos totales y cada persona ve su propia elección. Si quien propuso el plan modifica la fecha, el lugar o los detalles, el recuento vuelve a cero para votar sobre la idea actualizada. Los lectores del viaje consultan el resultado.

En el detalle de un vuelo, abre **Plano de salida** o **Plano de llegada** para consultar las terminales de Mactán-Cebú (CEB), Busuanga (USU) o Manila-Ninoy Aquino (MNL). En Cebú y Manila, **Vista del plano** permite elegir una planta para localizar los aseos o mostradores de información cartografiados. En la copia HTML marca **Incluir coordenadas y el mapa** para consultarlos sin cobertura. Cebú ofrece además el plano interactivo de Living Map y Manila enlaza los planos de llegadas y salidas de la T3 de ANA. [Cobertura y reproducción](docs/prueba-de-aceptacion.md#planos-de-terminales-en-filipinas)

Si tienes el localizador y los datos del trayecto, puedes guardar el vuelo dejando vacío **Número de vuelo**. Escribe la referencia en **Localizador privado**. Recupera el número comercial en tu billete o en la web de la aerolínea. En la reserva, elige **Corregir o cancelar** y envía el número a revisión. Al aprobarlo, el grupo lo verá en la agenda y los viajeros podrán abrir el seguimiento por número y fecha. [Gestión de reservas en Philippine Airlines](https://www.philippineairlines.com/us/en/faq/manage-booking-faqs.html) · [Consultar la reserva en Cebu Pacific](https://help.cebupacificair.com/article/how-to-add-or-link-a-booking-to-120798)

Si la reserva solo tiene localizador y has recibido un pase `.pkpass`, abre **Mi cartera → Consultar datos de embarque**. TripPanel coteja en privado la referencia y la salida prevista, o los dos aeropuertos y la salida cuando falta una de las referencias. Si coinciden, puedes abrir el rastreador con el número comercial del pase. Indica el día de salida que figura en el billete si falta la zona horaria del aeropuerto. El número del pase sigue en tu cartera personal.

En **Consultar puntualidad y retrasos**, usa la fecha de salida que aparece en el billete. Si la reserva incluye la zona horaria del aeropuerto de origen, TripPanel calcula ese día a partir del horario confirmado. Si falta la zona, sugiere el día de la agenda. Puedes ajustar la fecha de consulta en la web y en la copia sin conexión. FlightStats abre el vuelo de ese día. **Copiar enlace de este vuelo** comparte únicamente el número comercial y la fecha elegida. Flightradar24 permite comparar fechas y Skyscanner ofrece una búsqueda por número de vuelo. Si solo tienes el localizador, abre la confirmación de la aerolínea o impórtala para obtener el número de cada tramo. [Prueba con un vuelo nocturno](docs/prueba-de-aceptacion.md#consultar-el-estado-de-un-vuelo-sin-coste)

En **Alertas de precio y asiento**, puedes seguir el precio de una ruta y fecha en Google Vuelos o crear una alerta de asiento en ExpertFlyer si cubre tu vuelo. Las dos cuentas son personales. ExpertFlyer incluye una alerta activa en el plan gratuito. El proveedor avisa al correo que configures. [Seguimiento de precios en Google Vuelos](https://support.google.com/travel/answer/6235879?hl=es) · [Plan gratuito de ExpertFlyer](https://www.expertflyer.com/free-program)

Para conservar el aviso en TripPanel, abre **Guardar un correo de alerta**, selecciona el EML y elige **Alerta personal de precio** o **Alerta personal de asiento**. Si usas la dirección de reenvío de tu viaje, antepón `[TripPanel precio]` o `[TripPanel asiento]` al asunto. La misma marca funciona al leer una carpeta IMAPS o importar un lote. El texto y los adjuntos quedan en tu bandeja personal. Puedes descartar el aviso y el grupo conserva su itinerario.

Para ver las calles dentro de la web puedes usar el mapa alojado por OpenStreetMap. Este ejemplo habilita el botón **Mostrar calles** en una instalación local. Basta con arrancar TripPanel, sin instalar un servidor cartográfico ni descargar Filipinas.

```sh
TRIPPANEL_STREET_TILES='https://tile.openstreetmap.org/{z}/{x}/{y}.png' ./trippanel
```

Abre **Viaje → Mostrar calles** (en móvil, abre primero **Mostrar mapa**). Al pulsar el botón, el navegador pide las imágenes de la zona visible y dibuja sobre ellas las paradas autorizadas del filtro actual. El proveedor recibe tu IP y la zona consultada. **Volver al mapa sin conexión** recupera el fondo local. Con la variable vacía, la aplicación usa el fondo local. [Configuración del mapa](docs/autoalojamiento.md)

En el modo integrado, la cabecera lleva el selector de aplicaciones de KaiCorp Labs y el pie enlaza sus otras herramientas, la cuenta y la privacidad. Salen solos cuando `TRIPPANEL_ACCOUNT_URL` apunta a `account.kaicorplabs.com`; `KAICORP_FOOTER_LINKS=on` los fuerza y `KAICORP_FOOTER_LINKS=off` los apaga. Con la sesión de Account abierta, esos saltos entran sin volver a pedirla. En cualquier otra instalación, el pie solo indica quién hace TripPanel y ofrece el idioma. [Recorrido del selector y el pie](tests/house_browser.cjs)

Para añadir tiempos de conducción configura el [motor de rutas opcional](docs/autoalojamiento.md#mapa-y-rutas).

**Hoy** muestra el próximo tramo y la hora en la zona del viaje, y debajo una línea de tiempo del día con el margen entre tramos. En el móvil, **Hoy**, **Viaje** y **Cambios** quedan al pie de la pantalla. El contador de **Cambios** incluye propuestas, discrepancias vigentes, borradores y tus correos pendientes de identificar. El signo + indica que hay más elementos en la bandeja o en la página siguiente. Si pierdes cobertura con la pestaña abierta, el reloj y la agenda siguen avanzando, incluso al pasar la medianoche. La fecha y la hora de la última sincronización te dicen hasta cuándo están actualizadas las reservas. Cuando vuelve la conexión, aparecen los cambios que el grupo haya aprobado. [Ensayo con un ferry nocturno](docs/prueba-de-aceptacion.md#ferry-de-medianoche-sin-cobertura)

Cuando un nombre coincide con varios aeropuertos, puertos o ciudades, **Añadir ubicaciones** muestra las alternativas. Puedes elegir por código o pulsar el mapa. Si se corta la conexión mientras ajustas un punto, el editor vuelve al fondo local y conserva tu selección. Si alguien ha editado la parada o la reserva, compara las dos posiciones antes de guardar. Volver a mostrar calles requiere una acción expresa.

**Cómo llegar** abre Google Maps con el destino cuando pulsas el enlace. Para reabrir un viaje sin red, prepara la [copia en el dispositivo](docs/copia-sin-conexion.md) o descarga el HTML con **Incluir mapa**. Ambos llevan el fondo y los puntos autorizados. [Formato del enlace de indicaciones](https://developers.google.com/maps/documentation/urls/get-started#directions_action)

El fondo regional se distribuye con TripPanel. Usa los polígonos terrestres de Natural Earth a escala 1:50 millones. Las calles, los tiempos de conducción y los cambios de tráfico requieren otro nivel de detalle. Para reproducir el archivo, descarga la fuente versionada y ejecuta `go run ./cmd/land ne_50m_land.geojson web/land.json`. El script comprueba el SHA-256 de entrada. [Datos originales](https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_land.geojson) · [Condiciones de Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/)

### Crear y editar ideas sin cobertura

En **Viaje → Guardar copia → Opciones de la copia y otros formatos**, elige las ideas personales, compartidas o ambas para la copia HTML. Marca **Incluir coordenadas** si quieres llevar los puntos y editarlos. Abre el archivo en el móvil. Puedes leer las ideas seleccionadas, editar las tuyas y crear ideas personales incluso con el teléfono en modo avión. Pulsa **Guardar archivo de la idea** antes de cerrar la copia.

Al volver a tener red, entra con el mismo perfil en **Viaje → Ideas → Importar idea editada**. Verás los cambios de nombre, día, nota o coordenadas antes de aplicarlos. Si también cambiaste ese dato desde otra sesión, elige qué valor conservar. La posición se revisa como un par de coordenadas. Los demás campos y la visibilidad vigente se conservan. Al cambiar una idea compartida, el grupo puede volver a votar. [Prueba de aceptación](docs/prueba-de-aceptacion.md#ideas-editadas-en-modo-avión)

### Ordenar las paradas de un día

En **Viaje → Ordenar paradas**, elige el día, el punto de partida y el destino. Puedes salir del puerto al bajar del ferry, visitar hasta ocho ideas con coordenadas y terminar en el aeropuerto. Para hacer un circuito, elige el mismo punto como partida y destino. Los filtros **Para mí** y **Todo el grupo** determinan qué reservas e ideas puedes elegir. El recorrido conserva los extremos y las reservas confirmadas mantienen sus horarios.

**Distancia en línea recta** busca el orden de menor distancia geográfica en tu navegador. Si el operador habilita el motor de rutas, quienes tengan permiso de aportación también pueden elegir **Tiempo de conducción**. TripPanel muestra el orden de menor tiempo estimado en coche, los minutos de cada tramo y el mapa utilizado. Si las dos reservas forman una conexión tuya, contrasta el recorrido con el margen hasta el cierre de equipaje o la siguiente salida. **Guardar recorrido en texto** descarga el resultado en tu dispositivo.

Si el motor deja de responder durante el cálculo, pulsa **Calcular por distancia en línea recta**. TripPanel conserva el origen, las visitas y el destino y calcula los kilómetros en tu navegador. Comprueba los cruces por carretera o ferry antes de usar ese orden.

Para usarlo en modo avión, descarga la copia HTML con **Incluir coordenadas y el mapa de la copia HTML** y selecciona las ideas que quieras llevar. En el archivo, abre **Ordenar paradas** para hacer el cálculo por distancia. [Ensayo con el ferry y el vuelo de Cebú](docs/prueba-de-aceptacion.md#recorrido-entre-el-ferry-y-el-vuelo-de-cebú)

### Proponer cambios de horario sin cobertura

En la copia de este dispositivo, pulsa **Anotar un cambio** en una reserva de la agenda. En **Borradores**, revisa la propuesta cuando recuperes la conexión. **Comparar con el viaje** muestra la hora original, la actual y la propuesta. Elige qué hacer con cada conflicto. La reserva solo cambia cuando se aprueba la propuesta.

En **Viaje → Guardar copia → Opciones de la copia y otros formatos**, marca **Preparar cambios de horario en la copia HTML**. Abre el archivo en el móvil y pulsa **Preparar cambio de horario** en la reserva. Puedes cambiar la salida y la llegada de un trayecto, las fechas de una estancia o el cierre de equipaje de un vuelo. Si el trayecto termina después de medianoche, indica la fecha de llegada. Añade el motivo y pulsa **Guardar archivo del horario**.

Cuando recuperes la conexión, abre **Cambios → Aplicar horario de una copia sin conexión** con el mismo perfil. Si otra persona ha modificado la salida o la llegada, verás el horario original, el vigente y el de tu archivo. Elige la fecha y la hora que quieres conservar para cada conflicto y guarda la propuesta. Solo la aprobación actualiza la agenda, el calendario compartido y los avisos. Si vuelves a importar el archivo, verás el estado de la propuesta. Si sigue pendiente y el grupo ha aprobado otra revisión del horario, podrás compararla de nuevo. [Prueba del ferry nocturno](docs/prueba-de-aceptacion.md#cambio-de-horario-del-ferry-sin-cobertura)

### Descargar el itinerario en PDF

En **Hoy → Guardar copia → Itinerario en PDF**, elige **Todo el grupo** para llevar los horarios de todos o **Para mí** para incluir tus reservas y el margen de tus conexiones. Las reservas se ordenan por día y hora. La copia indica cuándo se generó y qué zona horaria utiliza. Si cambia un horario, vuelve a descargarla.

Los localizadores y notas privadas solo se añaden si marcas la casilla y tienes acceso a la reserva. Los billetes originales se descargan con las opciones HTML y ZIP. Go prepara las páginas del itinerario con Pango y las une con `pdfunite`. La imagen incluye fuentes para destinos internacionales.

### Notas del viaje

En **Viaje → Notas**, escribe las indicaciones para llegar al muelle o guarda una referencia personal. Cada nota tiene título, texto y una fecha opcional. Empieza como personal. Si marcas **Compartir con el grupo del viaje**, también podrán leerla quienes tengan acceso de lectura al viaje. Solo su autor puede editarla o eliminarla. El enlace de lectura público y el calendario muestran las reservas confirmadas.

En **Guardar copia → Opciones de la copia y otros formatos → Notas del viaje que incluir**, elige personales, compartidas o ambas. En el HTML puedes editar el texto de cada nota propia y pulsar **Guardar cambio de esta nota** antes de cerrar el archivo. Cuando recuperes la conexión, abre **Notas del viaje → Importar nota editada** con el mismo perfil. Compara el texto con la versión del servidor y guarda la redacción que quieras conservar. La revisión muestra quién puede leerla en ese momento.

En el ZIP, `viaje.json` identifica el archivo opcional `notas.json` mediante `notesFile`. Cada nota conserva su texto, autor, fecha, visibilidad y versión. También puedes marcar **Notas visibles** al duplicar un viaje si quieres reutilizarlas en el nuevo grupo.

### Tareas y equipaje

En **Viaje → Preparativos**, añade una tarea o un artículo de equipaje. Por defecto es personal. Para coordinar algo con el grupo, elige una persona responsable o déjalo compartido sin asignar. La fecha es opcional. **Mis tareas y equipaje** reúne lo que tienes asignado y tu lista personal. **Preparativos del grupo** añade los preparativos que el grupo comparte.

En **Preparativos**, abre **Guías por destino** para consultar **Visados y derechos en Filipinas**. El ejemplo de Filipinas y los vuelos con un aeropuerto filipino identificado tienen acceso directo a la guía. Para una entrada turística, elige la nacionalidad del pasaporte y los días previstos. Para una incidencia aérea, indica el trayecto, la compañía operadora y qué ocurrió. Cada consulta enlaza la fuente oficial y muestra su fecha de revisión. Las respuestas se calculan en el navegador. Para llevarte la guía, selecciónala en **Guardar copia del viaje**. [Casos y cobertura](docs/prueba-de-aceptacion.md#visados-y-derechos-en-filipinas)

Quien crea un elemento puede editarlo, cambiar su visibilidad o eliminarlo. Los miembros con permiso de aportación o revisión pueden marcar o desmarcar elementos compartidos. Quienes tienen acceso de lectura consultan su estado. El enlace público y el calendario solo muestran el itinerario.

Para marcar un preparativo sin cobertura, descarga la **copia HTML**, ábrela en el navegador y marca la casilla. Antes de cerrar el archivo, pulsa **Guardar cambios de preparativos**. Al volver a tener red, abre **Viaje → Preparativos → Importar cambios sin conexión** con el mismo perfil. Selecciona el JSON, revisa los cambios y aplícalos. TripPanel señala los elementos que cambiaron mientras estabas fuera o dejaron de estar disponibles. Puedes revisar su estado actual en la lista. El archivo de cambios contiene los identificadores, las versiones y las marcas de estado.

En **Preparativos → Mis plantillas**, guarda una selección de hasta 200 tareas y artículos con un nombre. Abre la plantilla desde otro viaje con el mismo perfil para revisar las fechas y pulsa **Añadir al viaje**. Una tarea prevista dos días antes de la salida volverá a vencer dos días antes. Los artículos personales seguirán siendo tuyos y los compartidos quedarán disponibles para asignarlos al nuevo grupo. Puedes aplicar cada plantilla una vez por viaje. Si la eliminas, los preparativos ya creados siguen en sus viajes.

### Duplicar un viaje

Si creaste el viaje, abre **Ajustes → Duplicar viaje**. Los demás miembros pueden abrir **Viaje → Duplicar viaje**. Elige un nombre y la nueva fecha de inicio. Puedes copiar el itinerario, las ideas visibles y los preparativos por separado. El nuevo viaje conserva la zona horaria y desplaza las fechas, incluidas las llegadas nocturnas y las salidas de alojamientos. Empiezas como único miembro y puedes invitar al nuevo grupo.

Los tramos aparecen en **Por confirmar**. Abre uno, revisa el horario, selecciona a quienes viajan y añade el nuevo localizador o billete si lo tienes. Al confirmar se incorpora a la agenda y al calendario compartido. Los billetes, localizadores, costes, enlaces de acceso y datos del grupo anterior quedan en el viaje original. Las ideas copiadas empiezan con cero votos y los preparativos vuelven a estar por hacer.

### Cambiar o borrar un viaje

Quien creó el viaje lo gestiona en **Ajustes**: el nombre, la fecha de inicio y la zona horaria. La zona solo se puede cambiar mientras el viaje no tiene reservas, ideas, propuestas ni tramos por confirmar, porque cambiarla movería sus horas. El viaje de ejemplo no se puede editar.

Para borrarlo, escribe su nombre exacto y pulsa **Borrar viaje**. Desaparece para todo el grupo con sus reservas, documentos, ideas, notas, costes y avisos, y no se puede deshacer desde la aplicación. Las copias de seguridad lo conservan hasta que rotan. Restaurar una lo recupera, pero devuelve toda la instalación al momento de esa copia.

### Costes por moneda

En **Viaje → Costes**, abre **Personales** o **Compartidos** y añade un coste. Introduce el concepto, la fecha, la moneda y el importe. Puedes vincularlo a una reserva. Para anotar un reembolso, usa un importe negativo. Por ejemplo, un billete de 1.250,25 PHP se introduce como `1250,25`. Un reembolso de `-50,25` deja un total de 1.200,00 PHP.

Cada lista suma los importes en su moneda original. Los personales solo son visibles para su autor. Los compartidos también los ven los miembros con permiso de lectura. Quien creó el coste puede editarlo, cambiar su visibilidad o retirarlo mientras tenga permiso de escritura. TripPanel valida los decimales de cada moneda con una copia local del catálogo ISO 4217 publicada el 17 de septiembre de 2026. [Catálogo de SIX, organismo de mantenimiento de ISO 4217](https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml)

En **Guardar copia**, la opción **Costes que incluir** empieza en **Ninguno**. Puedes añadir tus costes personales, los compartidos o ambos al HTML y al ZIP. Las copias ya descargadas conservan la visibilidad que elegiste al crearlas. En el ZIP, el campo opcional `costs` guarda los importes y totales como cadenas decimales exactas. El enlace público y el calendario quedan reservados para el itinerario.

Compartir un coste lo hace visible en el viaje. El reparto de gastos y la liquidación de saldos se realizan fuera de TripPanel.

### Llevar la agenda y los billetes en el móvil

Para consultar el viaje desde el icono, abre TripPanel desde ese icono con conexión. En **Hoy** o **Billetes**, elige **Guardar copia → Preparar copia**. Selecciona los documentos y elige una frase de al menos 12 caracteres. Vuelve a abrir la copia en ese mismo navegador o aplicación y prueba a leer un billete antes de salir. Puedes llevar varios viajes con la misma frase.

La copia del dispositivo incluye tu agenda confirmada y el mapa de referencia. Abrir calles y pedir indicaciones requieren red. Cambiar de cuenta o cerrar sesión elimina las copias y sus borradores. Un cierre por caducidad las bloquea hasta volver a entrar con la misma cuenta. [Opciones, recuperación y límites de la copia](docs/copia-sin-conexion.md).

Para llevar el viaje en **Archivos de iPhone**, abre **Guardar copia**, marca los billetes y pulsa **Guardar agenda y billetes (ZIP)**. Antes de salir, toca el ZIP en Archivos para descomprimirlo. Abre `viaje.html` para leer la agenda y la hora de actualización. Cada reserva indica su archivo, por ejemplo `adjuntos/0001.pdf`. Puedes abrirlo directamente en la carpeta `adjuntos` sin conexión. En Android, extrae el ZIP en el almacenamiento local y conserva juntos el HTML y la carpeta de adjuntos. Si el visor admite JavaScript verás el siguiente hito y la cuenta atrás. Si bloquea los enlaces locales o los scripts, la agenda sigue indicando la ruta de cada archivo. En las opciones puedes incluir las instrucciones privadas de recogida y devolución.

**Hoy** distingue la copia guardada en el dispositivo del último archivo generado. La copia puede quedar desactualizada si cambian las reservas, sus ubicaciones o los billetes. Comprueba que has guardado los archivos en el dispositivo. [Cómo funciona el aviso](docs/copia-sin-conexion.md)

La copia es una instantánea. Los cambios de hora, sustituciones y revocaciones posteriores no actualizan los archivos que ya guardaste. Elimina las copias antiguas y usa un dispositivo de confianza. [Comprobación en modo avión](docs/aceptacion-v0.9.0.md#pruebas-externas-pendientes)

### Exportar la agenda en JSON y los billetes originales

En **Guardar copia**, selecciona los billetes que quieras llevarte y pulsa **Descargar ZIP con JSON**. El archivo `viaje.json` usa UTF-8 y `schemaVersion: 1`. Identifica el viaje, fecha, zona horaria y participantes. Incluye las reservas vigentes, los datos privados que puedes abrir, los cambios visibles, tus conexiones y las ideas que puedes consultar. Activa la casilla de coordenadas para incluir las paradas e ideas geolocalizadas. Guarda el archivo en un dispositivo de confianza.

Cada elemento de `attachments` identifica su reserva mediante `bookingId` y contiene la ruta relativa dentro del ZIP, nombre original, tipo MIME, tamaño en bytes y SHA-256. Los originales seleccionados se encuentran en `adjuntos/`. Con la selección vacía se descarga solo el JSON. El ZIP sirve para llevar los datos a otra herramienta. La recuperación de una instalación completa usa la [copia de SQLite](docs/autoalojamiento.md).

El campo opcional `checklist` de `viaje.json` contiene las tareas y los artículos de equipaje visibles para quien descarga la copia. Cada entrada conserva el responsable, la fecha, el estado y la versión. Las exportaciones anteriores a esta función carecen del campo.

### Noches y traslados por resolver

En **Viaje → Confirmado**, **Por resolver** reúne los cambios que esperan revisión y lo que falta en el itinerario. Para esto último compara las reservas asignadas a cada viajero. Busca las noches entre su primera y última reserva fechada. Un alojamiento cubre hasta la fecha de salida y un trayecto nocturno cubre las noches a bordo. Para una estancia antigua que solo tiene entrada cuenta la primera noche. Puedes completar la fecha desde **Ver → Corregir o cancelar** y aprobar el cambio en **Cambios**.

Entre dos reservas con lugares distintos, TripPanel busca traslados de esa persona que enlacen origen y destino. Admite varias etapas y comprueba las horas registradas, incluido el cierre de equipaje. Un traslado sin hora puede acreditar el recorrido, aunque su margen sigue pendiente. La comparación usa los nombres compartidos de los lugares. Si dos nombres designan el mismo lugar o pensáis ir andando, corresponde al grupo interpretar la sugerencia. **Añadir estancia** y **Añadir traslado** abren el formulario con las fechas y los viajeros del filtro. El viajero revisa los campos antes de guardar.

## Historial personal de vuelos

Abre **Mis vuelos** en las herramientas de **Viaje** o en **Mis viajes**. Verás los tramos que tienes asignados en tus viajes reales y cuya salida ya pasó en la zona horaria del viaje. Una hora antigua ambigua por el cambio de reloj entra en el historial al día siguiente. Elige **Volé**, **No viajé** o **Por confirmar**. Tu marca es privada, también si participas como lector. Puedes abrir la reserva de otro viaje y volver a los mismos filtros.

El año de salida delimita las estadísticas. Solo tus tramos marcados como volados suman viajes, destinos y kilómetros en línea recta. La cobertura indica cuántos tienen coordenadas tanto en origen como en destino. El filtro de estado acota la lista, paginada en grupos de 25. Un cambio aprobado en la reserva deja su marca pendiente de revisión. Un billete reenviado que TripPanel identifica como duplicado mantiene su única reserva. [Prueba del historial](docs/prueba-de-aceptacion.md#historial-personal-de-vuelos)

## Revisar los avisos de cambios

En **Cambios → Mis avisos de cambios**, comprueba qué reservas tuyas tienen un cambio confirmado. El panel distingue el horario vigente de las propuestas pendientes e indica si están activos el correo y los avisos del dispositivo. Abrir el panel no solicita permisos ni te suscribe.

Usa **Ver en Cambios** para revisar los horarios, las personas afectadas y el margen de una conexión antes de decidir. Mientras la propuesta siga pendiente se conservan el horario y el calendario. Al confirmarla en TripPanel, cada viajero afectado recibe un aviso en la aplicación. El envío externo depende de sus preferencias. Si se deshace el cambio antes del envío, se descarta el aviso obsoleto de la cola. Un correo o una notificación que ya se entregaron no se pueden retirar.

## Recibir avisos por correo

Abre **Viaje → Preferencias e integraciones → Mis avisos por correo**, elige qué tipos de reserva seguir y con cuánta antelación y verifica tu dirección con el código recibido. La suscripción es personal y específica del viaje. Puedes cambiarla o desactivarla desde el mismo sitio. Los cambios aprobados tienen su propia casilla. Una oferta o discrepancia permanece en la bandeja de la aplicación.

El recordatorio usa el cierre de equipaje cuando lo hay, la salida para el resto de los transportes y la entrada para una estancia. La hora se interpreta en la zona del viaje. Si falta o resulta ambigua en un cambio de hora, se omite ese recordatorio. En modo Account, la entrega requiere que el titular conserve al menos una sesión con autorización vigente. El servidor aplaza los mensajes hasta que vuelva a acreditarse, dentro del plazo de cada aviso. Un recordatorio vence a la hora de la actividad y un cambio confirmado, al cabo de 24 horas.

### Configurar el envío

Usa la [plantilla SMTP](deploy/smtp.env.example) con los valores de tu proveedor. Guarda la contraseña fuera del repositorio.

El proceso web gestiona la cola de SQLite y comprueba los envíos cada 30 segundos. Para habilitarlo, el operador configura el relay en el entorno del servicio y lo reinicia. La instalación local funciona también con el envío desactivado.

| Variable | Uso |
| --- | --- |
| `TRIPPANEL_SMTP_HOST` | Host del relay autorizado |
| `TRIPPANEL_SMTP_FROM` | Dirección remitente habilitada en el relay |
| `TRIPPANEL_SMTP_MODE` | `starttls` por defecto, `tls` para TLS desde la conexión o `local` para un relay de loopback sin credenciales |
| `TRIPPANEL_SMTP_PORT` | Por defecto 587 para STARTTLS o 465 para TLS. Indica el puerto del buzón de pruebas en modo local |
| `TRIPPANEL_SMTP_USER`, `TRIPPANEL_SMTP_PASSWORD` | Credenciales opcionales inyectadas juntas desde el almacén de secretos |

**Aceptado por el servidor de correo** indica que el relay aceptó el mensaje. Si responde con un rechazo temporal, TripPanel vuelve a intentarlo con el mismo identificador. Si se interrumpe la conexión durante la entrega y falta confirmación, muestra **Entrega sin confirmar** y conserva el registro para evitar un segundo envío. La baja elimina los envíos que aún estén en cola. Tras restaurar una copia hay que activar de nuevo los avisos y verificar la dirección. [Comportamiento SMTP](https://datatracker.ietf.org/doc/html/rfc5321#section-4.5.4.1)

## Avisos en este dispositivo

En iPhone y iPad, abre TripPanel en Safari y elige **Compartir → Añadir a pantalla de inicio**. Activa **Abrir como app web** si aparece esa opción. Abre el icono de TripPanel y entra en tu viaje. [Instalar una app web en iPhone](https://support.apple.com/es-es/guide/iphone/iphea86e5236/ios) · [Web Push en iPhone y iPad](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)

En **Viaje → Preferencias e integraciones → Avisos en este dispositivo**, elige los cambios confirmados, los tipos de reserva y la antelación. Pulsa **Activar en este dispositivo** y permite los avisos. El alta termina cuando aparece «Preferencias guardadas para este dispositivo». Si el permiso está bloqueado, revísalo en los ajustes. Si el dispositivo no confirma el alta, puedes reintentar con las opciones que acabas de elegir.

Cada navegador y cada viaje se activan por separado. Una notificación de cambio abre **Cambios**. Un recordatorio abre **Hoy**. La pantalla bloqueada muestra un mensaje genérico.

El servicio push del navegador recibe la dirección de entrega, el momento del aviso y una carga cifrada para el dispositivo. TripPanel comprueba el viajero, la reserva, las preferencias y la vigencia de la sesión antes de entregar. Al cerrar esa sesión de Account se eliminan sus altas. Tras restaurar una copia o renovar la suscripción del navegador, abre los avisos del viaje para activarlos de nuevo. [Configuración de Web Push](docs/autoalojamiento.md)

## Terminales, muelles y equipaje del billete

En **Añadir reserva**, elige **Vuelo** para anotar la terminal de salida y la de llegada, o **Ferry** para anotar los muelles. Usa los datos de la confirmación del operador. Puedes dejar cada campo vacío y corregir los valores al revisar una importación. En una reserva con varios tramos, cada tramo tiene sus propios campos.

El grupo puede consultar los puntos de embarque en el detalle, el calendario compartido y la copia sin conexión. Si anotas «una maleta de 20 kg» en **Equipaje incluido (privado)**, podrán verlo quien aportó la reserva y los viajeros de ese tramo. Para llevar esa información en un PDF, elige **Incluir datos privados** al descargarlo. Las asignaciones en directo de la aerolínea o la naviera se consultan con el operador.

## Añadir un tren

En **Añadir reserva → Tipo de reserva → Tren**, introduce las estaciones, el día y la hora de salida. Si el tren llega al día siguiente, completa también la fecha de llegada. Puedes indicar el número de servicio, el andén de salida y las plazas asignadas al grupo en **Coche y asiento privados**. El número y el andén aparecen en la agenda compartida. Las plazas solo están disponibles para quien aporta el billete y quienes viajan con él. El PDF personal permite incluirlas y el calendario compartido convierte las horas locales del viaje a UTC.

Las estaciones pueden situarse en el mapa y las conexiones tienen en cuenta la llegada del tren para calcular el margen hasta la siguiente salida. Para recibir un recordatorio de tren, marca **Tren** en **Mis avisos por correo**. [Prueba del tren nocturno](docs/prueba-de-aceptacion.md#tren-nocturno-y-conexión)

## Reservar un restaurante o una actividad

En **Añadir reserva**, elige **Restaurante** o **Actividad**. Introduce el nombre que verá el grupo, la fecha y los viajeros. Si aún no sabes la hora, déjala en blanco. En la agenda aparecerá **Hora pendiente**. Introduce **00:00** solo para medianoche. Una vez que sepas la hora de inicio puedes añadir el fin y, si termina otro día, la fecha correspondiente. El punto de encuentro, las plazas reservadas, el localizador y el billete quedan disponibles para quien aporta la reserva y los viajeros seleccionados.

La agenda y el calendario compartido muestran el nombre y el horario vigente. Desde el detalle puedes proponer un cambio de inicio o de fin. Para recibir un aviso antes del inicio, selecciona la categoría en **Mis avisos por correo**. La importación CSV admite `lugar`, `inicio`, `fin`, `fecha de fin`, `dirección` y `plazas`. En un evento ICS de categoría `RESTAURANT` o `ACTIVITY`, el título identifica la reserva y una ubicación distinta se propone como dirección privada. [Prueba de aceptación](docs/prueba-de-aceptacion.md#cena-y-actividad-nocturna)

## Organizar un crucero con escalas

En **Añadir reserva**, elige **Crucero**. Introduce el puerto y la hora de salida, el puerto de llegada y la fecha y hora de llegada de la primera etapa. Usa la zona horaria del viaje, que aparece junto al formulario. Puedes añadir el nombre del barco, el camarote y el billete.

Pulsa **Añadir etapa del crucero**. La siguiente etapa recoge el barco, el puerto de llegada y la fecha desde la que puedes continuar. Indica la salida real de la escala y elige sus viajeros. El camarote es privado por etapa. Un PDF compartido puede abrirse entero desde cualquiera de las etapas a las que tenga acceso el viajero.

En **Viaje**, selecciona un día para ver si estás navegando o en puerto. El detalle muestra la llegada y la siguiente salida de cada escala. Si un cambio aprobado deja una salida antes de la llegada, las dos horas quedan visibles con un aviso. El calendario publica un evento por etapa. La copia HTML incluye el mapa del puerto si has guardado sus coordenadas y elegido incluir el mapa. [Caso de aceptación en Filipinas](docs/prueba-de-aceptacion.md#crucero-de-cebú-a-manila)

## Guardar mi pase en la cartera

Abre una reserva en la que figures como viajero y pulsa **Mi cartera**. Puedes guardar el archivo `.pkpass` original de hasta 4 MiB, el enlace a Google Wallet que te envió el operador, o ambos. En un crucero o un viaje con varias escalas, abre la etapa a la que corresponde el pase. Cada viajero gestiona su propia cartera, también quien tenga el rol de lectura en el viaje.

En un vuelo, pulsa **Consultar datos de embarque** para ver la puerta, la terminal, el estado y los horarios que la aerolínea haya incluido como datos estructurados en el archivo de Apple. Por ejemplo, si la salida prevista era a las 23:40 y la actualizada es a las 00:25 del día siguiente, verás **+45 min**. Las horas aparecen en la zona del viaje. Comprueba el número de vuelo y el día que muestra el pase. La información corresponde al archivo que guardaste. Si la aerolínea te envía una actualización, puedes reemplazar el archivo. Para consultar el estado en directo, abre el enlace de seguimiento de la reserva.

**Abrir pase .pkpass** entrega el archivo firmado para abrirlo en un dispositivo compatible. **Abrir en Google Wallet** lleva al enlace original. Para disponer del pase sin cobertura, añádelo a la cartera de tu teléfono antes de salir y comprueba que abre. TripPanel conserva los pases personales fuera del itinerario compartido, del calendario y de las exportaciones. **Quitar** retira el pase de TripPanel. Las copias que ya guardaste en otros dispositivos se gestionan allí.

En instalaciones directas, la comprobación de la firma requiere el ejecutable `openssl`. La imagen de TripPanel lo incluye. [Formato y firma de Apple Wallet](https://developer.apple.com/library/archive/documentation/UserExperience/Conceptual/PassKit_PG/Creating.html) · [Formato de enlace de Google Wallet](https://developers.google.com/wallet/generic/web)

## Guardar un billete con varios tramos

En **Añadir reserva**, introduce el primer trayecto y pulsa **Añadir otro tramo** para cada salida o estancia del mismo billete. Ordénalos por fecha y hora y marca quién viaja en cada uno. Si el proveedor da un localizador para todo el billete y otro para un tramo, puedes guardar ambos. Una confirmación pegada, un PDF o un correo con secciones numeradas como `Tramo 1` y `Tramo 2` prepara los tramos para revisarlos antes de guardarlos.

Quien aporta el billete y las personas asignadas a cualquiera de sus tramos pueden descargar **el documento entero**. Conviene subir billetes por separado cuando contengan datos que un viajero de otro tramo no deba ver. Las notas, los asientos y los enlaces que escribes en cada tramo solo se muestran a su aportante y a quienes viajan en él. Al pegar una confirmación multitrayecto, el texto original completo queda disponible para quien lo pegó.

En **Reservas y billetes**, busca el localizador y abre un tramo para pasar al siguiente. Cada tramo tiene su propio evento de calendario, historial y avisos. Si el proveedor cambia una salida, el resto conserva sus horas. Al guardar varios tramos para usarlos sin cobertura, el archivo HTML y el ZIP incluyen el billete una sola vez. [Prueba con dos vuelos y un billete](docs/prueba-de-aceptacion.md#dos-vuelos-en-un-billete)

## Añadir un coche de alquiler

En **Añadir reserva → Coche de alquiler**, introduce la fecha, la hora y la oficina de recogida. Indica también la oficina y la hora de devolución. Si lo devuelves otro día, completa la fecha de devolución. Las oficinas pueden coincidir. Marca a los viajeros que tendrán el coche disponible y guarda las indicaciones para recoger o entregar las llaves en sus campos privados. También puedes adjuntar el bono del proveedor.

En **Viaje** puedes elegir cualquier día del alquiler. El mapa sitúa cada oficina en el día correspondiente. El grupo ve las oficinas y los horarios. El aportante y los viajeros asignados pueden consultar el bono, el localizador y las indicaciones privadas. Desde el detalle puedes proponer nuevas fechas y horas. Si activas **Coche de alquiler** en **Mis avisos por correo**, recibirás un recordatorio antes de la recogida y otro antes de la devolución.

El CSV admite `fecha de recogida`, `hora de recogida`, `oficina de recogida` y sus equivalentes de devolución. El calendario compartido conserva un evento desde la recogida hasta la devolución. Al duplicar el viaje se trasladan las oficinas y los horarios al nuevo itinerario. [Prueba de aceptación del alquiler](docs/prueba-de-aceptacion.md#coche-de-alquiler-en-cebú)

## Enlaces de una reserva

En **Añadir reserva**, **Enlace privado de la reserva** guarda la página del proveedor donde se gestiona. En **Más enlaces** puedes añadir el del check-in y el de cómo llegar. En una reserva con varios tramos, cada tramo tiene los suyos. En el detalle aparecen, en este orden, **Abrir enlace de la reserva**, **Hacer el check-in** y **Cómo llegar**. Los ven quien aporta la reserva y sus viajeros. Nunca salen en el enlace de lectura, en el calendario compartido ni en las respuestas de lectura de un asistente.

Un enlace a un buzón o a una cuenta personal (Gmail, Outlook, Yahoo, iCloud Mail, Proton Mail o TripIt) solo funciona con la sesión de quien lo aportó. TripPanel lo guarda como fuente original y solo se lo muestra a esa persona, con **Consultar fuente original (solo tú)**. Pasa igual si el enlace llega al pegar una confirmación, al importar un calendario o desde un asistente, y con los enlaces de ese tipo que ya estaban guardados. Los enlaces se añaden al crear la reserva.

## Pegar una confirmación o un enlace

En **Añadir reserva → Importar reservas → Pegar texto o enlace**, pega la confirmación, su enlace web o ambos. TripPanel sugiere los campos que reconoce en el texto. Si tienes solo el enlace, completa el tipo, la fecha y los datos de la reserva. Puedes consultar la web del proveedor pulsando **Consultar enlace original**. La revisión funciona en local y cargar el borrador no abre esa página.

La revisión indica qué campos faltan para el tipo de reserva elegido. Corrige los datos y marca a quienes viajan. Puedes cerrar el borrador y recuperarlo durante 24 horas desde **Cambios → Importaciones por revisar**. En una reserva de un solo tramo, quien la aportó y sus viajeros pueden consultar **Ver aportación original** en el detalle. Si la confirmación abarca varios tramos, el texto completo queda en el detalle del primero para quien lo pegó. Si corriges el enlace, **Abrir enlace de la reserva** usa el nuevo y la aportación conserva el original. Volver a pegar la misma confirmación en el mismo viaje y con la misma cuenta abre la reserva guardada. El formulario manual también admite un enlace privado.

Las confirmaciones en español e inglés admiten horas en formato de 24 horas y con AM o PM. Por ejemplo, «Departure: 7:30 PM» aparece como 19:30 en la revisión. Una fecha numérica como «03/04/2027» queda por completar porque podría significar el 3 de abril o el 4 de marzo.

## Importar varios archivos de un viaje

Abre **Añadir reserva → Importar reservas**. Puedes mezclar hasta 50 billetes PDF, capturas JPG o PNG, correos EML, calendarios ICS y tablas CSV. Los documentos y correos admiten hasta 4 MiB por archivo. Para calendarios y tablas, el límite es de 512 KiB y 200 entradas en UTF-8.

Pulsa **Preparar importación**. El navegador envía un archivo cada vez. Puedes pausar el envío, cerrar la web y volver desde **Cambios → Importar reservas → Ver mis lotes**. Tu recibo está disponible durante 24 horas desde la creación del lote. Al volver, selecciona los archivos pendientes. TripPanel comprueba el nombre, el tamaño y la huella del contenido y continúa desde el último archivo preparado.

En **Ver entradas** puedes revisar cada reserva, corregir sus datos y elegir a los viajeros. Las filas con errores aparecen junto a las válidas. Un correo EML se abre en tu bandeja de revisión. Si una fuente ya está guardada, el recibo permite abrir su reserva. Si descartaste el borrador, el recibo lo indica. Para prepararlo de nuevo durante esas 24 horas puedes usar la importación individual.

## Importar un calendario ICS o un CSV

Abre **Añadir reserva → Importar reservas** y selecciona un archivo UTF-8 de hasta 512 KiB y 200 entradas. El resultado identifica cada fila o evento y permite abrir su borrador. En **Cambios** puedes retomar los borradores durante 24 horas. Corrige los campos y marca a quienes viajan antes de confirmar. El original de la entrada queda disponible en el detalle para el aportante y los viajeros asignados.

Si compartes un vuelo entre viajes de TripPanel con zonas distintas, el calendario lleva la fecha y el desfase UTC del cierre de equipaje. El borrador convierte el plazo a la zona de destino. Si cae el día anterior, conserva esa fecha para la agenda, los avisos y el cálculo de las conexiones. También puedes indicarla en **Detalles del trayecto** o usar **Convertir horas del billete** al crear el vuelo. Si la hora se repite por el cambio de reloj, revisa el dato original en la nota privada. Mientras falte una hora de cierre inequívoca, los avisos toman como referencia la salida.

En Tripsy, abre el itinerario, pulsa los tres puntos y elige **Export CSV**. Carga ese archivo en TripPanel. En un vuelo, el borrador toma los aeropuertos de `Departure` y `Arrival`, el número de vuelo de `Transport Number` y los horarios de `Starts` y `Ends`. Convierte las horas a la zona del viaje. Si una fecha admite dos interpretaciones, puedes leer el valor original antes de completarla. El localizador y las notas son privados. Los nombres de invitados del CSV se conservan en la fuente para que elijas a los viajeros de TripPanel al confirmar. [Formato publicado por Tripsy](https://tripsy.help/article/93-exporting-your-itinerary) · [Prueba con un itinerario ficticio](docs/prueba-de-aceptacion.md#csv-de-itinerario-de-tripsy)

Si tienes `tripit-trips.csv` del conversor público de TripWaffle para datos de TripIt, carga el archivo en ese mismo formulario. El recibo muestra el viaje de origen en cada fila. Al confirmar una fila, la reserva se guarda en el viaje que tienes abierto. TripPanel convierte la salida y la llegada desde sus respectivas zonas horarias a la zona del viaje. Las fechas sin hora conservan su día. Cuando falta la zona de una hora local o coincide con un cambio de hora ambiguo, el valor original queda en la fuente para que lo revises. Selecciona los viajeros que podrán leer el localizador y las notas antes de confirmar. [Conversor de TripWaffle](https://tripwaffle.com/tripit-exporter/) · [Prueba con un CSV descargado del conversor](docs/prueba-de-aceptacion.md#csv-de-tripwaffle-para-datos-de-tripit)

Si tienes un calendario de TripIt, carga el archivo `.ics`. Para un vuelo con título como `TP204 NRT to CEB`, el borrador recupera el número, el origen y el destino. Con las citas de entrada y salida de un mismo hotel, revisa las fechas en el borrador de estancia. Si hay varias parejas posibles, completa la salida manualmente. Asigna los viajeros antes de confirmar. [Prueba de estancias](docs/prueba-de-aceptacion.md#estancias-de-un-calendario-de-tripit) · [Prueba con calendarios de TripIt](docs/prueba-de-aceptacion.md#vuelos-de-un-calendario-de-tripit)

El calendario admite eventos individuales con hora UTC, zona IANA o una hora local sin zona, que se interpreta en la del viaje. Una cita de día completo conserva la fecha. Para estancias y traslados puedes dejar la hora pendiente. Una estancia sin hora de entrada se exporta como evento de día completo y carece de recordatorio hasta que confirmes la hora. La fecha final del calendario corresponde a la salida del alojamiento. El recibo señala los eventos cancelados, las series recurrentes y las zonas desconocidas. Los avisos y asistentes del calendario se omiten al preparar los campos de la reserva. [Formato iCalendar](https://www.rfc-editor.org/rfc/rfc5545.html)

El CSV admite coma, punto y coma o tabulación, comillas dobles y campos multilínea. Usa fechas `AAAA-MM-DD` y horas `HH:MM`. Las cabeceras admitidas incluyen `id`, `tipo`, `fecha`, `origen`, `destino`, `salida`, `llegada`, `fecha de llegada`, `número de vuelo`, `número de tren`, `andén`, `asiento`, `cierre de equipaje`, `fecha de cierre de equipaje`, `lugar`, `entrada`, `fecha de salida del alojamiento`, `proveedor`, `enlace`, `localizador`, `nota` y `resumen`. Los nombres internos en inglés también se admiten. [Equivalencias](internal/domain/booking_import_csv.go)

```csv
id,tipo,fecha,origen,destino,salida
F1,ferry,2027-02-09,Bohol,Leyte,10:35
```

Al volver a cargar el archivo desde la misma cuenta y viaje, TripPanel reconoce el UID de calendario o el identificador de la fila. Para un CSV sin identificador, compara sus columnas y valores. Si cambia una entrada con el mismo identificador, el recibo conserva la versión anterior y te permite revisarla. El calendario exportado por el propio viaje reconoce las reservas existentes. El [lector de calendarios](internal/domain/booking_import_calendar.go) forma parte del servidor.

## Billetes personales y compartidos

Para llevar dos tarjetas de embarque individuales y una captura común, guarda la reserva sin adjuntar el PDF general. En **Reservas y billetes**, abre el tramo y pulsa **Añadir documento**. Si ya aportaste uno, encontrarás la acción en **Gestionar documentos**.

- Quien tenga acceso a la reserva y permiso de aportación puede añadir hasta diez archivos por tramo, de uno en uno. Se admiten PDF, PNG y JPEG de hasta 4 MiB, imágenes de hasta 24 megapíxeles y nombres con extensión de hasta 120 caracteres.
- Al elegir el archivo puedes editar su nombre para distinguirlo de otros billetes. Solo tú y los viajeros que marques podéis abrir cada documento. Deja la selección vacía para que sea privado. Para compartir una captura común, marca a los destinatarios de ese tramo. El resto del grupo puede ver el horario sin ver tus documentos.
- Para cambiar quién puede abrir un archivo que aportaste, usa **Gestionar documentos → Editar acceso**. Puedes modificar los destinatarios sin volver a subirlo. El archivo mantiene su contenido y cualquier aviso sobre cambios en la reserva. Si el documento original corresponde a varios tramos, añade una tarjeta individual al tramo que quieras compartir por separado.
- Para cambiar el archivo, pulsa **Sustituir**, revisa los destinatarios y confirma. Quien pierda acceso ya no podrá abrir el enlace. Las copias que haya descargado previamente se conservan.
- En **Guardar copia**, selecciona cada documento que quieras llevar. El ZIP guarda una ruta por archivo y `viaje.html` muestra los nombres y enlaces. Los documentos adicionales elegidos para el ZIP con JSON llevan `bookingId` y `documentId`. Los enlaces de lectura y calendarios omiten los documentos.

Con permiso de aportación, el asistente puede usar `put_document` con `requestId`, `booking`, `name`, `file` en base64 y `travelers` con los identificadores de los viajeros autorizados. Una lista vacía conserva el archivo solo para quien lo aporta. Para sustituirlo, usa un nuevo `requestId` e indica `replace` y `version` según la respuesta de `list_own_documents`. Esta consulta devuelve únicamente los identificadores y versiones de tus documentos añadidos al tramo. Al reintentar la misma operación, conserva el `requestId`.

## Extracción de documentos

La extracción se ejecuta en el equipo que aloja TripPanel. Instala Poppler y Tesseract con `brew install poppler tesseract` en macOS o `sudo apt install poppler-utils tesseract-ocr tesseract-ocr-eng` en Debian y Ubuntu. El formulario manual también funciona sin estas herramientas. Para usar español e inglés en el OCR, instala los datos de idioma correspondientes y configura `TRIPPANEL_OCR_LANG=spa+eng`.

Se procesan archivos de hasta 4 MiB, capturas PNG/JPEG de hasta 24 megapíxeles y las primeras cuatro páginas de cada PDF. Las páginas con texto se leen directamente y las páginas escaneadas pasan por OCR. Para una captura de más de 6 megapíxeles se prepara una copia temporal reducida y se conserva el original a su resolución completa.

El borrador es privado para quien lo subió. Durante 24 horas se puede recuperar desde **Cambios → Importaciones por revisar** o volviendo a subir el archivo original. También se puede descartar. Tras confirmar, repetir la carga del mismo archivo en el mismo viaje y con la misma persona abre la reserva existente. La lectura de adjuntos y la impresión de itinerarios comparten un turno por proceso. Una segunda petición puede esperar. Si el turno y la espera están ocupados, la interfaz avisa de que puedes reintentar.

## Recibir reservas por correo

En **Cambios → Abrir bandeja**, importa un archivo EML de hasta 4 MiB. La bandeja personal muestra remitente, asunto, fecha de recepción, estado, texto y hasta diez adjuntos PDF, PNG o JPEG. Al comparar el correo con una reserva, si el texto indica una cantidad como `Ocupantes: 2` o `Guests: 2` en una línea propia y hay tres viajeros asignados, aparecen ambas cifras. Revisa a quién cubre cada servicio. La asignación se conserva. Si el correo se refiere a una reserva nueva, elige el texto o un adjunto, corrige los datos y confirma los viajeros. También puedes vincularlo a una reserva a la que tengas acceso. El texto original y los adjuntos siguen en tu bandeja. La reserva comparte con sus viajeros las horas en discusión y el billete que elegiste al crearla.

Busca por asunto, trayecto o número de vuelo. Los filtros **Por revisar**, **Repetidos**, **Alertas** y **Revisados** se pueden combinar con la búsqueda. Un aviso repetido puede seguir pendiente de revisión. **Volver a la bandeja** recupera el filtro y la posición. En **Comparar viajeros con otro correo** puedes contrastar dos cantidades explícitas sin modificar la reserva.

Una coincidencia de localizador o de contenido del billete permite identificar una reserva. Las ofertas mantienen el horario vigente. La bandeja registra el canal y las repeticiones desde que está disponible esa información. La entrega del mismo mensaje varias veces conserva una sola copia por viajero en el viaje. Los correos distintos que proponen el mismo horario completo para la misma versión de una reserva pueden compartir una decisión pendiente. Cada original permanece en su bandeja privada y conserva su propia verificación. Las discrepancias se revisan por separado.

### Leer una carpeta personal por IMAP

Si tu instalación ofrece IMAP, abre **Cambios → Abrir bandeja → Carpeta de correo**. Crea una carpeta para el viaje en tu proveedor y mueve allí las confirmaciones. Introduce el nombre exacto de la carpeta, tu usuario y una contraseña de aplicación. **Leer ahora** importa los mensajes que ya estén en ella. Puedes activar después la lectura cada 15 minutos. **Continuar lectura** permite avanzar por una carpeta grande.

TripPanel abre la carpeta en modo de solo lectura. Los mensajes conservan sus marcas de leído y se revisan en tu bandeja personal. El nombre visible del remitente y la conexión al buzón son insuficientes para aprobar automáticamente una reprogramación. **Desconectar carpeta** borra la conexión de la base activa y conserva los recibos ya importados. Puedes revocar también la contraseña en tu proveedor.

El administrador habilita un único proveedor de IMAPS por instalación y guarda la clave de cifrado en el entorno privado del servicio. El proveedor debe aceptar autenticación con usuario y contraseña sobre TLS. El acceso exclusivo mediante OAuth requiere otro adaptador. El alcance real de la contraseña lo determina el proveedor. Usa una credencial dedicada y, si el proveedor lo permite, restringe su acceso a la carpeta del viaje. [Perfil de configuración](deploy/imap.env.example)

### Conectar un servidor de correo propio

Configura `TRIPPANEL_MAIL_DOMAIN` con el dominio que administre el servidor de correo entrante. El proceso web y el agente de entrega necesitan ese mismo valor y la misma base de datos. En la bandeja de cada viaje, **Crear dirección de reenvío** genera una dirección personal revocable. El MTA debe dirigir los destinatarios de ese dominio al agente local y entregar el mensaje MIME por la entrada estándar. Para ensayar con una base local ya inicializada y el dominio ficticio `entradas.example`, sustituye el destinatario por la dirección generada en esa instancia.

```sh
TRIPPANEL_MAIL_DOMAIN=entradas.example ./trippanel inbound \
  --db .data/trippanel.sqlite3 --recipient "$destinatario_del_sobre" < reserva.eml
```

El destinatario procede del sobre SMTP que recibió el MTA. El código de salida 0 confirma la entrega, 67 indica una dirección desconocida o revocada, 65 indica un mensaje incompatible y 75 indica un fallo temporal. En modo Account, el agente y el proceso web deben recibir la misma configuración de identidad. Si han caducado todas las sesiones del titular del buzón, el agente devuelve 75 para que el MTA conserve el mensaje en su cola hasta el próximo intento.

La aprobación automática de un vuelo requiere que un revisor habilite **Regla de correo** en esa reserva y autorice un remitente. El MTA puede pasar `--verified-sender` únicamente cuando su propia verificación acredita esa dirección. Derivar ese argumento de cabeceras aportadas por el usuario anularía la verificación. Un correo reenviado dentro de otro o subido como EML se revisa manualmente. La regla actual reconoce el asunto **Reprogramación confirmada** con cuerpo de texto plano y los campos `Localizador`, `Fecha`, `Vuelo anterior`, `Salida anterior` y `Nueva salida`, cada uno en su propia línea. Puede incluir `Nuevo vuelo` y `Cierre de equipaje`. El horario y la reserva anteriores deben coincidir.

### Contrastar un aviso con la reserva

En **Cambios**, abre **Revisar correo** para elegir una reserva existente o preparar una nueva. Una indicación como `Number of guests: 2` permite contrastar la cantidad con las plazas reservadas o, si faltan, con los viajeros asignados. Tú decides a quién cubre el servicio. Si importaste el aviso, **Ver fuente → Abrir mi correo original** abre tu copia privada. Los demás viajeros con acceso al tramo pueden ver el resumen del cambio sin la dirección del remitente ni el mensaje original.

Si hay una cantidad explícita, abre **Comparar viajeros con otro correo** y elige otra confirmación de tu bandeja para el mismo viaje. Una recogida para tres y una estancia para dos pueden ser correctas. Verás las dos cantidades sin cambiar las reservas ni compartir los mensajes.

Cuando el localizador corresponde a varios tramos de la misma reserva, indica en una línea `Tramo: 2 de 3` o `Leg: 2 of 3`. Si el vuelo anterior o el número de tramos se contradicen, el horario se conserva. Un revisor con acceso al tramo puede contrastar el aviso con el billete y elegir **Cerrar sin cambiar la reserva**. El historial conserva quién hizo la revisión.

Ante una propuesta de horario el revisor también puede elegir **Rechazar propuesta**. Se cierra únicamente esa propuesta. El horario y el resto de pendientes se conservan. El grupo no recibe un aviso y volver a importar el mismo correo o archivo de horario no reabre la propuesta.

### Cuando el vuelo cambia de día

Desde **Cambios → Abrir bandeja**, importa el aviso del operador. TripPanel reconoce los campos de salida y llegada en español e inglés. Por ejemplo, una nueva salida el 7 de febrero a las 23:30 puede tener una nueva llegada el 8 a la 01:10. La propuesta muestra ambas fechas, las horas, el número de vuelo y el cierre de equipaje que indique el aviso. El calendario y los avisos personales se actualizan al aprobar la propuesta.

Usa la zona horaria del viaje. Las fechas pueden escribirse como `2027-02-07`, `7 de febrero de 2027` o `February 7, 2027`. Cuando cambia el día de salida y la reserva ya tiene una llegada o un cierre de equipaje, el aviso debe confirmar también esos datos. Una fecha ambigua, dos horas contradictorias o una cancelación dejan el horario vigente para que una persona lo contraste. Las ofertas quedan en su propia categoría. [Dos avisos equivalentes para probar](fixtures/reprogramaciones-es-en.json)

## Conectar un asistente

### Revisar y limitar permisos

Abre **Asistentes** dentro del viaje para ver los permisos efectivos de cada conexión y su último uso. En una conexión específica con varios permisos, pulsa **Reducir permisos**, deja marcados los que conservará y guarda. El cambio se aplica a esa clave u OAuth del viaje. Recuperar permisos requiere una autorización nueva. Si quieres retirar el acceso completo, elige **Revocar** y comprueba el alcance antes de confirmar.

TripPanel invalida la credencial local y muestra si Account pudo confirmar el cierre individual de la sesión delegada. Una respuesta sin confirmar no permite volver a usar la credencial en TripPanel. Si decides retirar en Account la autorización completa de la aplicación, puedes afectar a otras sesiones. Las claves de cuenta se distinguen de las conexiones de un viaje y su revocación se aplica a todos los viajes.

### Acceso por OAuth a un viaje

Abre **Asistentes** en la cabecera o en **Menú** en el móvil. Dentro de un viaje ves sus conexiones y tus claves de cuenta, con los permisos que tienen allí. **Revocar en todos los viajes** invalida esa clave de cuenta en toda la aplicación. En **Mis viajes → Asistentes** puedes consultar todas tus conexiones.

1. Si aparece la guía, elige **ChatGPT**, **Codex**, **Claude Code** u **Otro asistente** y sigue sus pasos. Para un registro personal, comprueba que la dirección de retorno coincide exactamente con la que muestra tu asistente. Copia la URL del servidor MCP y, cuando corresponda, el identificador del cliente. Inicia OAuth desde el asistente.
2. En TripPanel comprueba el identificador del cliente y la dirección de retorno. Elige un viaje y marca solo los permisos que necesites. Si el asistente pide lectura, estará seleccionada al principio. La aportación y la revisión se autorizan por separado.
3. Pulsa **Permitir durante una hora** o **Denegar**. En una instalación con Account se confirma también la identidad. Para renovar el acceso, vuelve a conectar desde el asistente.
4. Pide al asistente que liste tus viajes y pulsa **Comprobar conexión** en la guía. Consulta el viaje, los permisos actuales, la caducidad y el último uso. Pulsa **Revocar** para retirar el acceso. Una conexión puede quedar limitada si cambia tu papel en el grupo. Con el permiso de aportación el asistente puede elegir con quién comparte los documentos que añade dentro de la reserva.

Si aparece **OAuth sin configurar**, el operador puede habilitar la guía con `TRIPPANEL_MCP_SELF_SERVICE=1` o registrar clientes mediante `TRIPPANEL_MCP_CLIENTS`. [Configuración, clientes probados y límites](docs/oauth-mcp.md)

### Credenciales manuales

Desde **Asistentes** abre **Opciones avanzadas → Crear clave manual**. El alcance depende del lugar donde la crees.

- **Todos tus viajes** desde **Mis viajes → Asistentes** o **Asistentes de todos tus viajes**. Solo esta credencial puede crear, editar y borrar viajes.
- **Este viaje** desde la cabecera del viaje o **Viaje → Preferencias e integraciones → Conectar un asistente**. Cualquier otro viaje le responde que no está disponible.

Asigna un nombre y los permisos. Copia la URL y la cabecera `Authorization` en un cliente MCP con transporte Streamable HTTP y cabeceras personalizadas. En la instalación local el endpoint es `http://127.0.0.1:8765/mcp` y el cliente debe poder llegar a ese equipo. La credencial se muestra una vez y caduca en 30 días. **Asistentes** lista todas tus credenciales con el viaje al que llegan y su último uso, y permite revocarlas.

| Permiso | Herramientas | Resultado |
| --- | --- | --- |
| Lectura | `list_trips`, `get_itinerary`, `get_changes` | Tus viajes con tu papel en cada uno, y los horarios, viajeros y propuestas visibles para ti. La respuesta excluye localizadores, notas privadas, documentos, enlaces privados de las reservas, enlaces compartidos y texto original de los mensajes. |
| Aportación | `add_booking`, `import_email`, `propose_time`, `propose_booking_change`, `put_document`, `list_own_documents` | Crea una reserva, importa un correo, propone cambios, añade o sustituye documentos y consulta los identificadores y versiones de los que aportaste. La reserva, y cada uno de sus tramos, puede llevar sus enlaces privados en `links`: `booking`, `checkin`, `directions` y `source`, uno de cada como máximo; `url` equivale a `booking`. Los ven quien aporta la reserva y sus viajeros, salvo `source`, que solo ve quien la aporta. Un enlace a un buzón o a una cuenta personal se guarda siempre como `source`, y la respuesta lo cuenta en `sourceLinks`. El asistente proporciona un `requestId` estable para que el mismo reintento devuelva el identificador ya creado. |
| Revisión | `approve_change` | Aplica una propuesta visible al revisor, con las mismas garantías de versión y avisos que en la web. |
| Gestión, solo para todos los viajes | `create_trip`, `update_trip` | Crea un viaje en tu nombre, con un `requestId` estable para que el reintento no lo duplique. Cambia el nombre, la fecha o la zona de los viajes que creaste, con las mismas reglas que **Ajustes**. |
| Borrado, solo para todos los viajes | `delete_trip` | Borra un viaje que creaste en dos pasos. La primera llamada devuelve el nombre, el número de reservas, quién pierde el acceso y un código que caduca a los 10 minutos. La segunda, con ese código, lo borra. El asistente puede completar ambos pasos sin confirmación en la web. Viene desmarcado. |

Con una credencial de todos tus viajes, las herramientas de un viaje piden su identificador, que el asistente obtiene con `list_trips`. Cada llamada se limita al papel que tienes en ese viaje: si en uno solo puedes consultar, el asistente tampoco puede cambiar nada allí. El borrado por MCP tiene el mismo alcance que en **Ajustes**, y las copias de seguridad también conservan el viaje hasta que rotan.

Para corregir un tramo por MCP, toma su `id` y `revision` de `get_itinerary`. Llama a `propose_booking_change` con `booking`, `revision`, `requestId`, `reason` y `operation`. Usa `correct` con los campos que cambian o `cancel` para retirarlo. Comprueba la comparación de `get_changes` antes de llamar a `approve_change`. Para una cancelación se requiere además `confirmBooking` con el identificador del tramo confirmado por la persona.

Con permiso de lectura, si `add_booking` contiene un localizador y coincide con un tramo por tipo, fecha, trayecto y viajeros, devuelve `status: review` y los identificadores a revisar. La coincidencia es independiente del valor del localizador privado. Solo si la persona confirma que es otra reserva se repite la llamada con el valor de `confirmDistinct` recibido.

Para aportar una confirmación por MCP, selecciona el correo en tu asistente o dale el archivo `.eml`. Si el asistente puede obtener el mensaje original, `import_email` lo envía en base64 al viaje elegido, con un máximo de 4 MiB por mensaje. Recibes el identificador del recibo. En **Cambios → Abrir bandeja** puedes revisar el texto y los adjuntos compatibles igual que con una importación desde la web. La credencial de TripPanel no da acceso a tu correo. Puedes usar este recorrido con el dominio de correo entrante desactivado.

Con Account, al crear la credencial Account te pide que confirmes el acceso. TripPanel guarda esa autorización cifrada y la renueva al usarla, como mucho cada 15 minutos. La credencial queda suspendida si sales del grupo de TripPanel, si Account rechaza la renovación o si se cierra esa sesión en Account; entonces hay que crear otra. Revocarla o borrar el viaje al que pertenece retira el acceso del asistente a TripPanel y elimina la autorización guardada. Cerrar la sesión web no desconecta a los asistentes.

La retirada de una credencial y la de toda la concesión de TripPanel son acciones distintas. Desde [GoTrue 2.198](https://github.com/supabase/auth/releases/tag/v2.198.0) el proveedor restringe el cierre de sesión con credenciales de cliente OAuth. Para invalidar también las sesiones de TripPanel en el proveedor, retira la autorización de la aplicación desde Account. Esta acción afecta a las demás sesiones del mismo cliente.

La aplicación valida la credencial, su vigencia y el rol de la persona en cada llamada. Las credenciales creadas antes de la v0.4.0 siguen valiendo en modo local; con Account hay que crearlas de nuevo. Si vuelves a la v0.3.0, ninguna credencial funciona en esa versión; al regresar a la v0.4.0 vuelven a valer, y las que crees mientras tanto se trasladan. El transporte se puede contrastar con la [especificación de MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). [Historial de pruebas de v0.10.0](https://github.com/Ulzuhan/trippanel/tree/v0.10.0/tests)

## Copiar y recuperar una instalación

Ejecuta la copia en el equipo que aloja la base. El directorio de destino debe existir. SQLite toma una instantánea consistente de las transacciones confirmadas, incluidas las que aún están en el WAL. El archivo contiene billetes, buzones y datos de acceso. Guárdalo en almacenamiento privado con la protección y la retención acordadas para tu instalación.

```sh
./trippanel backup --db .data/trippanel.sqlite3 --output /ruta/copias/viaje.sqlite3
./trippanel restore --backup /ruta/copias/viaje.sqlite3 --db /ruta/ensayo/recuperada.sqlite3
./trippanel --port 8766 --db /ruta/ensayo/recuperada.sqlite3
```

La copia y la restauración comprueban la integridad de SQLite, las referencias entre tablas y el esquema básico de TripPanel. Ambas crean un archivo nuevo con permisos 0600. En una instalación con Account, los viajeros deben volver a identificarse tras la restauración. Recuperan los viajes y los roles que tenían en la fecha de la copia. Antes de volver a abrir el servicio, contrasta la lista de miembros y sus permisos con las bajas o cambios posteriores.

La restauración invalida los enlaces de lectura y calendario, las invitaciones pendientes, las credenciales MCP y las direcciones de recepción de correo. También retira las reglas de aprobación automática por remitente. Cada titular puede volver a habilitar los accesos que necesite. Quienes usaban el calendario compartido deben suscribirse a la URL nueva.

Para comprobar la recuperación, abre una reserva modificada y compara los bytes del billete con el original. Verifica los permisos con dos viajeros distintos, comprueba que la URL anterior del calendario devuelve 404 y compara el calendario servido por el enlace nuevo con el de la copia. Las pruebas automatizadas usan datos ficticios.

En un relevo de producción, detén el servicio web y la entrega de correo antes de cambiar el volumen activo. Recuperar una instantánea devuelve el viaje al momento de esa copia. La vuelta a una versión previa del programa se ensaya sobre los datos **actuales**. [Procedimiento de despliegue](docs/autoalojamiento.md)

## Verificar

```sh
npm test
go vet ./...
go -C tests/mcpsdk test -count=1 ./...
```

Con Playwright y sus navegadores instalados, ejecuta `go run ./cmd/webcheck horizon_browser.cjs` en Chromium y `TRIPPANEL_ROUTE_BROWSER=webkit go run ./cmd/webcheck horizon_browser.cjs` en WebKit. Consulta en [CI](.github/workflows/ci.yml) las dependencias de navegador, las variables de entorno y los ensayos con Account y GoTrue.

El módulo independiente [tests/mcpsdk](tests/mcpsdk) usa el SDK oficial de Go para verificar OAuth y las operaciones de los asistentes. Las dependencias del cliente de prueba quedan fuera del servidor.

Las pruebas usan una base temporal y HTTP local. Comprueban la persistencia de las reservas, las aprobaciones simultáneas, la privacidad de los documentos y la revocación del enlace y el calendario.

En una máquina con una imagen local puedes ejecutar `go run ./cmd/imagecheck --engine podman --arch arm64 --candidate localhost/trippanel:local`. Cambia la arquitectura si corresponde. El ensayo usa contenedores y un volumen temporales. Para verificar una actualización y un retorno reales, descarga la imagen publicada anterior y añade `--previous ghcr.io/ulzuhan/trippanel@sha256:…` con su digest completo. [Guía de autoalojamiento](docs/autoalojamiento.md)

## Documentación

- [Ficha de producto](docs/producto.md)
- [Prueba de aceptación](docs/prueba-de-aceptacion.md) y [viaje ficticio](fixtures/replay-viaje.json)
- [Guía de autoalojamiento](docs/autoalojamiento.md)

![Tres maneras de aportar reservas a un mismo itinerario](docs/visuals/flujo.svg)

![Maqueta de Hoy y Cambios con datos ficticios](docs/visuals/hoy-y-cambios.svg)

## Comprobación de sesiones con KaiCorp Account

La opción `TRIPPANEL_ACCOUNT_SESSION_SOCKET` acepta una ruta absoluta al
`check.sock` privado de TripPanel. Requiere OIDC y un cliente UUID. Monta en
lectura únicamente la carpeta del canal de TripPanel que sirve Account.
Deja la opción sin definir en instalaciones independientes.

El servidor comprueba la sesión del proveedor antes de acceder a un viaje
privado. Conserva las sesiones válidas que ya tenían ese identificador.
Si Account no responde, el fallo es temporal. Las descargas anteriores, el
acceso sin conexión y las autorizaciones MCP tienen su propio ciclo de vida.
