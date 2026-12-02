# Benchmark y plan de implementación de TripPanel

El objetivo es cubrir las tareas que hoy reparten TripWaffle, Tripsy, TripIt y Wanderlog sin hacer que todas compitan por la portada. La propuesta: **una agenda compartida para planificar, y un modo de viaje para saber qué toca ahora**. Ambos se apoyan en un registro que diferencia una idea, una reserva confirmada, una propuesta de cambio y el estado operativo en directo.

> [!IMPORTANT]
>
> **Hallazgo decisivo:** TripWaffle ya ofrece historial por reserva, autor de los cambios y alertas de conexiones. TREK ya es abierto, autoalojable y tiene MCP. La hipótesis a validar no es «somos los únicos»: es que un grupo con varias fuentes entiende y resuelve mejor los cambios desde un solo sitio, sin entregar el buzón ni depender de un proveedor de IA.

# Qué enseñan los competidores

Recorrido directo en [la demo de TREK](https://demo.liketrek.com/) por el tablero, el viaje de Islandia y Bookings. Para los otros productos, pantallas públicas y documentación de sus flujos. La demo de TREK no permite probar conexión MCP ni carga de documentos; no hice importaciones reales, pruebas con cuentas personales ni mediciones de latencia o cobertura.

| Producto | Evidencia de interfaz o flujo | Decisión para KaiCorp |
| --- | --- | --- |
| [TripWaffle](https://tripwaffle.com/) | Sus capturas muestran una línea vertical por días, tarjetas coloreadas por transporte o estancia, y el traslado como evento del mismo nivel que el vuelo. Su [FAQ](https://tripwaffle.com/faq/) documenta tarjetas reordenables, historial de cada evento, adjuntos junto a la reserva, huecos y avisos de conexión. | Las tarjetas deben entenderse de un vistazo. Tomar la cronología y el historial, pero llevar ofertas y conflictos a una bandeja transversal, no obligar a abrir cada tarjeta para recomponer qué cambió. |
| [Tripsy](https://tripsy.app/) | Las capturas separan categorías con iconos claros. [Su vista general](https://tripsy.help/article/100-trip-overview) pone primero la próxima actividad relevante para el usuario y permite ordenar accesos y módulos. [Invitados](https://tripsy.help/article/11-share-my-trips) y [MCP](https://tripsy.app/mcp) incluyen permisos y asignaciones. | Abrir en «lo próximo para mí», con un conmutador Todo el grupo. No poner gastos, estadísticas ni fotos al mismo nivel que el siguiente embarque. |
| [TripIt](https://www.tripit.com/web) | La pantalla pública ilustra la alerta de puerta como un mensaje de una línea. [TripIt Pro](https://www.tripit.com/web/pro/pricing) y su [ayuda](https://help.tripit.com/en/support/solutions/articles/103000063351-updating-flight-changes) distinguen seguimiento operativo y actualización del itinerario desde la confirmación. | Cada aviso empieza por el hecho y la acción. Mantener horario confirmado, operativo y propuesta como campos distintos. El calendario nunca sustituye un aviso urgente. |
| [Wanderlog](https://wanderlog.com/travel-maps) | La pantalla móvil pública de Oahu tiene pestañas Overview, Itinerary y Explore, selector de fecha, paradas numeradas, fotos y el tiempo entre sitios colocado entre filas. El mapa se filtra por días o categorías. | Copiar la relación entre paradas y trayectos, no la densidad visual. Mostrar mapa y agenda juntos al editar en escritorio; mapa bajo demanda en el móvil durante el viaje. |
| [TREK](https://github.com/liketrek/TREK) | En la demo real, la portada destaca el próximo viaje, fechas y viajeros; en el plan de Islandia conviven columna diaria, mapa y panel de búsqueda. Vuelo, recogida del coche y hotel aparecen el mismo día, con check-in visible. Bookings tiene su propia lista, filtros e importación. | Separar «dónde están mis reservas» de «qué orden siguen hoy». No replicar todas sus pestañas de inicio. La agenda y la bandeja de cambios se implementan en TripPanel. |

# Matriz de paridad y fases

Paridad por tareas de usuario, no por número de pantallas. **Alfa**: primera prueba con un grupo. **Beta**: sustituye una hoja de viaje sin depender de IA. **Paridad avanzada**: incorpora proveedores de datos y capacidades especializadas. Los elementos avanzados quedan en la lista, no ocultos tras un «lo veremos».

| Línea | Alfa | Beta | Paridad avanzada |
| --- | --- | --- | --- |
| Viaje y reservas | Viaje compartido, vuelos, ferries, estancias y traslados; fechas locales, trayectos nocturnos y pasajero por tramo; localizador, dirección, terminal o muelle, equipaje, enlace y adjunto. | Tren, coche, restaurante, actividad, notas y reservas multitrayecto; búsqueda, duplicar viaje y vistas por tipo. | Cruceros con etapas, pases de cartera y más tipos. |
| Captura y migración | Formulario, enlace y texto; PDF/captura con vista previa; MCP para aportar y revisar en dos cuentas. | Reenvío por viaje, recibo de importación o error, reglas de deduplicación y migración inicial desde ICS/CSV; corpus de casos en varios idiomas. | Conexión opcional con bandeja, carga masiva y migradores dedicados con exportaciones reales de competidores. |
| Coordinación | Invitación, lectura y edición; quién reservó y para quién; historial y bandeja de cambios. | Compartir un resumen restringido, permisos por dato, avisos individuales y confirmación de lectura en cambios críticos si aporta valor. | Colaboración más rica: votaciones, listas asignadas, plantillas y edición offline con conflictos explícitos. |
| Día del viaje | Vista Hoy, guardar itinerario y billetes seleccionados; indicar cuándo se actualizó. Aviso de cambio confirmado y recordatorios básicos por correo. | Feed ICS revocable, PDF de viaje, alertas por categoría, push y huecos de alojamiento/traslado. Exportación JSON y adjuntos. | Datos en directo de puerta, terminal, equipaje, retrasos y cancelaciones; conexiones aeroportuarias, seguimiento compartible de un vuelo y cobertura visible. |
| Planificación | Notas e ideas separadas de lo confirmado; abrir dirección en mapas. | Mapa por días, paradas guardadas, rutas con estimaciones, tareas, packing y costes por moneda. | Optimización de rutas, mapas offline si resulta viable, alertas de precio/asiento, historial y estadísticas de vuelos, mapas de terminal, visados/compensaciones con fuentes. Reparto y liquidación vía TabUp cuando tenga la interfaz. |

# Pantallas que diseñaría

**1. Hoy.** Portada marcada por hora local, estado sin conexión y última actualización. Arriba una única tarjeta «Lo siguiente» con lugar, hora que no te puedes perder y acciones grandes: **Abrir billete**, **Cómo llegar**. Debajo, solo cambios que le afectan al usuario y la agenda inmediata. No empezar con un mapa de toda la ruta, un chat ni una foto de destino a pantalla completa.

**2. Viaje.** Escritorio: agenda como columna principal, mapa o detalle contextual a la derecha. Móvil: selector de días, lista compacta y botón «Mapa». Dos filtros: **Para mí / Grupo** y **Confirmado / Ideas**. El espacio entre dos tarjetas muestra traslado y margen, no solo distancia; los cruces de fecha dicen «llegas mañana» y señalan la zona horaria pertinente.

**3. Detalle de reserva.** Resumen visible, después viajeros, localizador y billete según permisos, plazos, fuente e historial. Mostrar información delicada solo al abrirla; no incluir códigos privados en avisos, calendario o enlaces de lectura. El comprador, quien importó y quienes viajan pueden ser personas distintas.

**4. Entrada y cambios.** «Añadir» abre Manual, Pegar, Subir o Asistente. La revisión enseña campos extraídos junto a la evidencia autorizada y señala lo que falta. La bandeja tiene tres estados principales: **Revisar importación**, **Cambio confirmado** y **Oferta pendiente**. Un conflicto muestra valores enfrentados, fuente y efecto sobre el itinerario antes de aplicar. Un correo que ofrece mover un tramo no cambia el horario ni el ICS.

**5. Documentos y acceso.** Centro de billetes y adjuntos agrupados por reserva. Compartir desde una vista previa idéntica a la del invitado. Invitación de edición requiere identidad; el enlace de lectura es revocable, privado por defecto y sin referencias, billetes ni notas privadas. Guardar offline es explícito y con aviso en dispositivos compartidos: revocar acceso en el servidor no borra una copia que ya se descargó.

## Dirección visual

Un cuaderno de viaje con la claridad de una tarjeta de embarque: fondos neutros cálidos, tipografía editorial solo en cabeceras y números tabulares para horas. Componente de día con una columna estrecha de horas, pictogramas por tipo y etiquetas con texto; no confiar solo en color. Ámbar para decisión pendiente, rojo solo para riesgo real, neutro para lo confirmado. Fotos pequeñas en la vista de planificación, no entre el usuario y el billete.

Ejemplo de tarjeta de cambio con datos ficticios:

~~~text
HOY · Hora local de Cebú                 Última sync 10:12
13:00  Vuelo · Cebú → Coron              Confirmado
       Antes 15:40 → Ahora 13:00
       Afecta a 3 viajeros · Fuente: aerolínea, 10:05
       Ferry 11:50 → cierre de equipaje 12:15
       25 min de margen bruto, pendiente del traslado
       [Ver impacto]  [Abrir billete]
~~~

# Decisiones que evitan rehacer el producto

- **Modelo de datos:** viaje, miembro, reserva, tramo/estancia, viajero asignado, documento, fuente y evento de cambio. Cada fuente propone valores; el servidor decide qué puede publicar. No sobrescribir un horario confirmado solo porque entró un mensaje más reciente. Si no se puede identificar la reserva con fiabilidad, sugerir coincidencia; nunca fusionar por número de vuelo únicamente.

- **Web y MCP usan las mismas reglas.** OAuth o credencial por persona y permiso por viaje; scopes separados para lectura, aportaciones y cambios; sin acceso al buzón desde el servidor por defecto. La herramienta propone, conserva la atribución y devuelve el resultado verificable. Para aplicar automáticamente una reprogramación debe coincidir la reserva, ser inequívoco el carácter confirmado y estar autorizada la regla. El contenido de los correos y PDFs es evidencia, no instrucciones; nunca se acepta una oferta ni se compra/cancela a través del producto.

- **Resiliencia y privacidad:** avisos repetibles sin duplicados, eventos ICS con identidad estable y reintentos; distinguir «guardado en TripPanel» de «ya lo actualizó tu calendario». La asistencia no es necesaria para abrir un billete. El núcleo funciona sin servicios comerciales; los mapas, OCR/IA, correo y datos aéreos son adaptadores con estado y cobertura visibles. No copiar credenciales de correo ni documentos personales al asistente por defecto.

- **La promesa abierta es comprobable:** demo pública ficticia, instalador reproducible ARM64/AMD64, esquema y exportación documentados, migraciones y prueba de restauración. TripPanel mantiene su propio código, modelo de reservas e imagen de distribución. KaiCorp Labs distribuye el código propio bajo la licencia MIT. [Licencia de TripPanel](../LICENSE)

# Cómo validar la aplicación propia

Ejecutar el lote ficticio sobre cada versión de TripPanel. Tres viajeros comparten una reserva de vuelo y Luz tiene otra en la misma salida. Los mensajes y billetes se entregan sin clasificar. Medir los pasos y el tiempo para aportar cada reserva, identificar el horario vigente y abrir el billete en móvil sin cobertura. Comparar también el historial tras dos aprobaciones simultáneas y el contenido del enlace y el calendario que recibe Noa. [Lote de entrada](../fixtures/replay-viaje.json) · [Procedimiento y resultados esperados](prueba-de-aceptacion.md)

La matriz anterior describe el alcance de las fases. El estado del código al 2 de diciembre de 2026 es el siguiente.

| Área | Disponible para probar | Trabajo pendiente |
| --- | --- | --- |
| Reservas y captura | Vuelos, trenes, ferries, estancias, traslados, restaurantes, actividades y coches de alquiler. El alquiler admite dos oficinas, recordatorios de recogida y devolución y un bono privado. Los trenes admiten número de servicio, andén y asiento privado. Para cenas y actividades se puede guardar el horario y un punto de encuentro privado. Formulario, texto pegado, enlace, PDF o captura con revisión, EML, MTA y MCP con permisos por viaje. Importación mixta de hasta 50 archivos, con reanudación durante 24 horas y revisión individual de documentos, correos, eventos y filas. Búsqueda por tipo, viajero y texto con historial por reserva. El historial personal de vuelos reúne los tramos asignados entre viajes, el estado que confirma cada viajero y las estadísticas por año. Una reserva multitrayecto comparte el billete y admite viajeros, cambios y avisos por tramo. Los cruceros reúnen sus etapas, distinguen días de navegación y escalas en puerto y reservan el camarote para los viajeros autorizados. Al duplicar el viaje, los tramos siguen agrupados y se confirman por separado. | Importadores con exportaciones reales de otros productos, conexión opcional con la bandeja de correo y pases de cartera. |
| Coordinación | Invitaciones y roles, aprobación de cambios, enlace de lectura y calendario revocables. PDF personal o del grupo, copia HTML y exportación ZIP. Las listas asignadas admiten marcas sin conexión con revisión de conflictos al volver. Las plantillas personales permiten reutilizar tareas y equipaje entre viajes. Las notas personales o de grupo se pueden editar sin cobertura y comparar con la versión vigente antes de guardar. El HTML permite crear y editar ideas propias sin cobertura. Al volver se revisan los conflictos por campo. Las ideas compartidas admiten un voto por viajero y muestran los totales al grupo. Los viajeros pueden preparar horarios de reservas sin cobertura, comparar la salida y la llegada con las vigentes y proponer el cambio para su aprobación. | Validar con el grupo si necesita confirmar la lectura de cambios críticos. |
| Planificación | Ideas y mapa por día y viajero, cartografía OSM alojada y fondo local offline. Tareas y equipaje con responsable y fecha. Costes personales o compartidos, reembolsos y totales por moneda. Huecos e intervalos de traslado por viajero. OSRM estima la conducción en Filipinas. Entre dos extremos fijos se pueden ordenar hasta ocho visitas por distancia geográfica en el navegador, también sin conexión, o por tiempo de conducción si el motor está habilitado. | Reparto y liquidación de costes cuando TabUp ofrezca el alta por MCP. |
| Avisos y operación | Avisos internos, SMTP verificado y Web Push cifrado por viaje y dispositivo, cliente Account, ensayo de retorno, CI multiarch y generador de ficha CD v2. | Piloto push en teléfonos físicos, datos aéreos en directo, alta real de Account y correo, release atestada, instalación en el host y anuncio público. |

El código y las pruebas de TripPanel se publican en GitHub. La publicación de las imágenes, la instalación en KaiCorp y el anuncio en la web siguen sus propios criterios de alta. [Repositorio público](https://github.com/Ulzuhan/trippanel) · [Despliegue en KaiCorp Labs](despliegue-kaicorp.md)

TripPanel agrupa los costes por moneda en su propia base de datos. El reparto en TabUp queda pendiente de una herramienta MCP de alta de gastos. En la revisión `28cf4f4` de TabUp (0.8.1), la interfaz disponible era `POST /api/trips/{id}/expense`, que comprueba el permiso de escritura en el grupo. [Rutas de TabUp](https://github.com/Ulzuhan/tabup/blob/28cf4f4d68947598daeaf66557d3ea87ea514b5a/internal/httpapi/server.go#L105) · [Alta de gastos y permisos](https://github.com/Ulzuhan/tabup/blob/28cf4f4d68947598daeaf66557d3ea87ea514b5a/internal/httpapi/trips_money.go#L214)

## Orden de implementación

1. **Núcleo local disponible.** Servidor Python, SQLite y las vistas Hoy, Viaje y Cambios. El servidor decide quién puede proponer o aprobar. La aprobación guarda el nuevo horario, la revisión y un aviso interno por viajero en la misma transacción. Cada reserva conserva su identidad en el calendario.
2. **Captura de reservas.** El formulario, la extracción local de PDF o captura y las herramientas MCP autenticadas usan el mismo núcleo. La vista previa permite corregir el OCR antes de guardar y conserva el original. La aportación por MCP devuelve el mismo resultado al reintentar una operación. La bandeja personal admite EML y entrega desde un servidor de correo propio. Reconcilia duplicados y ofertas, propone horarios y admite una regla explícita por remitente y reserva para reprogramaciones verificadas. El buzón de ejemplo permite repetir el ensayo con datos sintéticos.
3. **Versión alojada.** El acceso con Account/OIDC, las cookies para HTTPS, la caducidad y la recuperación de viajes desde otro dispositivo están implementados y tienen pruebas con GoTrue. Quedan el registro del cliente real, el ensayo a través del proxy y el alta en el host. Hay una imagen autoalojable y CI para construir, escanear y ensayar ambas arquitecturas. La copia y restauración de SQLite ya tienen un ensayo local con billetes y permisos. Se ha ensayado el retorno con datos actuales en ARM64 y AMD64 entre dos imágenes locales. La ficha del catálogo está preparada en la rama local de la web. El generador de la ficha CD v2 y el ensayo del motor cubren la promoción manual y el retorno. Para el alta supervisada quedan los digests publicados, el puerto real y la configuración de identidad del host. [Despliegue en KaiCorp Labs](despliegue-kaicorp.md)
4. **Beta.** Elegir y conectar el dominio de correo de KaiCorp. La agenda y el mapa ya comparten los filtros de día y viajero. Las ideas se pueden guardar en privado o compartir con el grupo para votar si interesa el plan. La web ya señala noches y traslados por completar por viajero, y una suscripción verificada permite recibir cambios y recordatorios por SMTP con filtros de categoría. Para el servicio público se ha elegido el relay de KaiCorp. Quedan aprovisionar la credencial específica y verificar la entrega en el host. Los viajeros ya pueden registrar un intervalo de duración con su fuente y ver cómo afecta a sus conexiones. El motor elegido para KaiCorp es OSRM autoalojado. El motor pasó el ensayo local con el grafo completo de Filipinas y consultas en Manila, Dávao y Cebú. El primer despliegue del Mac mini usa calles alojadas y estimaciones manuales. La variante de OSRM con límite de 128 MiB pasó el ensayo regional en laboratorio. Quedan el piloto con la carga real del host y la recepción de avisos push en teléfonos físicos. [Medidas de memoria](despliegue-kaicorp.md#presupuesto-de-memoria-del-mac-mini) Validar las integraciones con las pruebas de privacidad y reintento del mismo viaje.
