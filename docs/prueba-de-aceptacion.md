# Prueba de aceptación con un viaje ficticio

Usa [replay-viaje.json](../fixtures/replay-viaje.json) para comparar un prototipo propio y una posible extensión de TREK. No usar correos o billetes reales.

| Caso | Resultado esperado |
| --- | --- |
| Tres participantes aportan por asistente, PDF y formulario | Todos ven un solo plan y cada reserva indica de dónde salió. |
| Se vuelve a enviar el billete | Hay una reserva, sin cambios de calendario ni segundo aviso. |
| Llega una oferta opcional | Sigue vigente la hora 15:40. La oferta permanece separada. |
| La compañía confirma el cambio | 13:00 pasa a ser la salida vigente y 12:15 el cierre de equipaje. El margen bruto desde la llegada del ferry a las 11:50 es de 25 minutos, sin descontar el traslado. |
| Dos revisores actúan a la vez o la entrega se reintenta | Una sola revisión efectiva, una actualización del evento de calendario y un aviso por viajero afectado. |
| Aparece un horario contradictorio | La reserva conserva el último horario verificado mientras se revisa la discrepancia. |
| Otro pasajero tiene una reserva distinta en el mismo vuelo | No se fusiona por número de vuelo. |
| Un lector recibe un enlace o feed ICS | Puede consultar las horas autorizadas sin acceder a localizadores, documentos ni notas privadas. |
| Se pierde la conexión | Un viajero autorizado puede abrir su copia guardada y ver cuándo se actualizó. |

**Decisión:** extender TREK si esto funciona con permisos verificables, una reconciliación fiable y sin modificar el núcleo. Si para dar el control de acceso o mantener el historial se necesita un fork amplio, replantear la aplicación propia.
