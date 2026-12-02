# Ficha de producto de TripPanel

**Un solo itinerario para el grupo, aunque cada persona reserve por su cuenta.** Vuelos, ferries, alojamientos y traslados, con horarios, direcciones, localizadores y billetes donde hacen falta. La aplicación propia ya se puede ejecutar en local. La versión alojada está en preparación. En **Viaje** ya se pueden revisar noches y traslados por completar. Una instalación con SMTP puede enviar a cada viajero sus cambios y recordatorios por correo. [Configuración de los avisos](../README.md#recibir-avisos-por-correo)

# Cómo se arma un viaje

Alex aporta el vuelo que reservó para tres personas. Sam sube el PDF del ferry y Rai añade el traslado y la estancia a mano. Luz tiene otro billete para el mismo vuelo. Cada persona ve los tramos que le corresponden y puede consultar las horas que el grupo comparte. Si la aerolínea recoloca solo a los pasajeros de Alex, Luz conserva su itinerario. [Probar con el viaje de ejemplo](prueba-de-aceptacion.md)

# Vistas del producto

| Pantalla | Qué resuelve | Qué puedes hacer |
| --- | --- | --- |
| **Hoy** | ¿Qué me toca y qué necesito llevar a mano? | Ver el próximo tramo, abrir el billete permitido o ir al mapa. Guardar una copia antes de quedarte sin cobertura. |
| **Viaje** | ¿Cómo encajan todos los planes? | Ver agenda y mapa por días; alternar **Para mí / Todo el grupo**; abrir direcciones, localizadores, equipaje y horarios. |
| **Cambios** | ¿Qué cambió de verdad y a quién afecta? | Comparar antes y después, revisar la fuente y ver qué traslado, check-in o viajero queda afectado. |

# Qué pasa cuando llega otro correo

| Mensaje recibido | Qué haría el producto |
| --- | --- |
| **«Te ofrecemos salir antes»** | Lo muestra como oferta. No cambia la reserva ni el calendario. |
| **«Tu vuelo se ha reprogramado»** | Actualiza si la reserva y la fuente están claras; si no, pide revisar. Notifica a quienes viajan y marca las conexiones que conviene comprobar. |
| **«Adjuntamos de nuevo tu billete»** | Lo vincula a la reserva existente sin duplicar el tramo ni volver a avisar si nada cambió. |
| **Dos horarios se contradicen** | Mantiene visible el último horario confirmado y abre una revisión. |

En la versión local, cada persona con permiso de aportación dispone de una bandeja por viaje. Puede importar un EML o generar una dirección de reenvío si su instalación tiene un servidor de correo configurado. La aprobación automática requiere una regla que un revisor activa para un proveedor y un vuelo concretos. [Configuración y alcance del correo](../README.md#recibir-reservas-por-correo)

# Cómo encaja en KaiCorp Labs

En la web tendría una tarjeta junto a TabUp y DocDrop: **TripPanel · Todas las reservas del grupo, un solo plan.** Dos entradas: **Ver viaje de ejemplo** sin cuenta y **Crear un viaje** en la versión alojada. También se podría instalar en tu propio servidor. La IA es una entrada más, no un requisito. Solo se comparte lo que cada viajero autoriza; localizadores y billetes no salen en enlaces de lectura, avisos ni calendarios.

En modo alojado, una persona entra con su cuenta de KaiCorp Labs y necesita el grupo de TripPanel. El creador de cada viaje invita a los participantes y les asigna un rol. La misma cuenta recupera sus viajes al cambiar de dispositivo. Cualquier visitante puede abrir el itinerario ficticio de Filipinas en `/demo`. El plan de alta cubre la imagen del servicio, su primera puesta en marcha y la publicación de la ficha en el catálogo. [Despliegue en KaiCorp Labs](despliegue-kaicorp.md)

| Momento | Qué incluiría |
| --- | --- |
| **Primera versión usable** | Viajes por invitación, vuelos/ferries/estancias/traslados, formulario, PDF o captura con revisión, aportaciones desde asistentes compatibles vía MCP, bandeja de correo, historial de cambios, mapa por días, ideas y copia del viaje con el mapa y los billetes seleccionados. |
| **Siguiente entrega** | Alta del relay de KaiCorp para avisos, alta del dominio de recepción de reservas, avisos push y estimaciones de ruta. |
| **Paridad avanzada** | Seguimiento de puertas y retrasos con datos externos, más tipos de reserva, planificación de rutas y migradores. TabUp, cuando pueda recibir gastos vía MCP; no duplicar su reparto de gastos. |



[Volver al índice](../README.md)
