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
| [TREK](https://github.com/liketrek/TREK) | En la demo real, la portada destaca el próximo viaje, fechas y viajeros; en el plan de Islandia conviven columna diaria, mapa y panel de búsqueda. Vuelo, recogida del coche y hotel aparecen el mismo día, con check-in visible. Bookings tiene su propia lista, filtros e importación. | Separar «dónde están mis reservas» de «qué orden siguen hoy». No replicar todas sus pestañas de inicio. TREK es la base a evaluar si el objetivo acaba siendo un planificador generalista. |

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
14:30  Vuelo · Cebú → Coron              Confirmado
       Antes 15:40 → Ahora 14:30
       Afecta a 3 viajeros · Fuente: aerolínea, 10:05
       Margen estimado desde el ferry: 35 min
       Falta confirmar traslado y cierre de equipaje
       [Ver impacto]  [Abrir billete]
~~~

# Decisiones que evitan rehacer el producto

- **Modelo de datos:** viaje, miembro, reserva, tramo/estancia, viajero asignado, documento, fuente y evento de cambio. Cada fuente propone valores; el servidor decide qué puede publicar. No sobrescribir un horario confirmado solo porque entró un mensaje más reciente. Si no se puede identificar la reserva con fiabilidad, sugerir coincidencia; nunca fusionar por número de vuelo únicamente.

- **Web y MCP usan las mismas reglas.** OAuth o credencial por persona y permiso por viaje; scopes separados para lectura, aportaciones y cambios; sin acceso al buzón desde el servidor por defecto. La herramienta propone, conserva la atribución y devuelve el resultado verificable. Para aplicar automáticamente una reprogramación debe coincidir la reserva, ser inequívoco el carácter confirmado y estar autorizada la regla. El contenido de los correos y PDFs es evidencia, no instrucciones; nunca se acepta una oferta ni se compra/cancela a través del producto.

- **Resiliencia y privacidad:** avisos repetibles sin duplicados, eventos ICS con identidad estable y reintentos; distinguir «guardado en TripPanel» de «ya lo actualizó tu calendario». La asistencia no es necesaria para abrir un billete. El núcleo funciona sin servicios comerciales; los mapas, OCR/IA, correo y datos aéreos son adaptadores con estado y cobertura visibles. No copiar credenciales de correo ni documentos personales al asistente por defecto.

- **La promesa abierta es comprobable:** demo pública ficticia, instalador reproducible ARM64/AMD64, esquema y exportación documentados, migraciones y prueba de restauración. Si se reutiliza TREK, revisar primero si el diseño y su licencia [AGPL-3.0](https://github.com/liketrek/TREK/blob/main/LICENSE) encajan. También cabe un proyecto independiente usando solo una pieza de importación o contribuyendo el flujo al original.

# Prueba que decide si vale la pena

Preparar el mismo lote ficticio para TREK, TripWaffle y el prototipo: tres personas; ferry, vuelo, hotel y traslado separados; un PDF duplicado; dos pasajeros distintos en el mismo vuelo; una oferta sin aceptar; un cambio confirmado que reduce el margen; una confirmación contradictoria; pérdida de cobertura. Medir tiempo y número de pasos para aportar cada reserva, encontrar el billete en móvil, identificar el horario válido, ver a quién afecta y abrirlo sin señal. Comprobar con otro usuario que los enlaces e ICS no revelan los localizadores.

**Criterio para elegir:** si TREK resuelve el caso con una extensión pequeña, probar esa vía antes de mantener un fork de toda la suite. Si el principal trabajo es reconciliar cambios de múltiples fuentes y su impacto, construir ese núcleo y un prototipo de **Hoy**, **Viaje** y **Cambios**. No decidir stack completo, API aérea ni apps nativas hasta comprobar que esas tres pantallas hacen el trabajo mejor que el chat del grupo.

## Experimento de extensión de TREK

La [guía de plugins de TREK 5.2.2](https://github.com/liketrek/TREK/blob/v5.2.2/wiki/Plugin-Development.md) documenta una pestaña por viaje, un panel en la reserva y almacenamiento separado. Probar una pestaña Cambios antes de plantear un fork. Fijar la versión del host: la guía advierte que el generador declara un rango 4.x por defecto. El [permiso genérico de escritura](https://github.com/liketrek/TREK/blob/v5.2.2/wiki/MCP-Scopes.md) permite borrar y reordenar reservas: no equivale a aportar sin editar. Probar roles separados y no asumir atomicidad entre el almacenamiento del plugin y las reservas del núcleo.
