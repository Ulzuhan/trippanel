# Repartir un coste con TabUp

En **Viaje → Más → Costes del viaje → Grupo**, abre un coste positivo que hayas registrado y pulsa **Repartir con TabUp**. Elige un grupo abierto de TabUp y revisa quién pagó y quién participa. El pagador puede quedar fuera del reparto. Cambiar de grupo borra las selecciones de personas. Si el total que pagaste incluye una parte privada, ajusta el importe para el grupo. El coste original del viaje se conserva.

**Revisar envío** solicita el cálculo a TabUp. En móvil, despliega **Tu saldo en TabUp** para ver el efecto del reparto. Hasta pulsar **Confirmar y enviar**, el grupo conserva el saldo anterior. TabUp registra un gasto, visible para todo ese grupo. No se crean invitaciones ni pagos.

## Datos y correcciones

- El envío incluye un concepto genérico, la fecha del gasto, el importe, la divisa y las personas elegidas entre los miembros de TabUp. La revisión muestra la conversión y el reparto a partes iguales, incluido el ajuste de los céntimos.
- Las reservas, los nombres de los viajeros de TripPanel, el itinerario, los archivos, las notas privadas y los localizadores permanecen en TripPanel. La consulta de estado usa referencias opacas. Los grupos de TabUp se consultan con tu propia sesión.
- Solo puede enviar la persona que registró el coste, mientras conserve permiso de edición. Los costes privados, las devoluciones, la demo, los enlaces compartidos y las sesiones de asistentes quedan fuera de esta integración.
- **Ver en TabUp** abre el movimiento. Las correcciones posteriores se hacen en la aplicación correspondiente. No se modifica el gasto por cambiar la reserva ni se crea otro si el primero se elimina.
- Tras perder la respuesta, usa **Comprobar envío**. El botón consulta el movimiento original. Si el grupo, las personas o el tipo de cambio han cambiado, vuelve a revisar antes de confirmar. Si el navegador admite almacenamiento, el borrador de la pestaña se puede recuperar durante 24 horas con la misma sesión. Recuperar la conexión nunca envía el gasto por sí solo.

## Configuración opcional

La instalación debe usar KaiCorp Account u otro proveedor OIDC común con el mismo emisor y el mismo identificador de sujeto para esta persona en ambas aplicaciones. El navegador necesita dos sesiones aprobadas y vigentes. Utiliza orígenes HTTPS separados dentro del mismo sitio para que el navegador pueda enviar la cookie de cada aplicación. En pruebas se permiten dos puertos de la misma dirección de bucle local.

| Aplicación | Variable | Valor |
| --- | --- | --- |
| TripPanel | `TRIPPANEL_TABUP_ORIGIN` | Origen de TabUp sin ruta, por ejemplo `https://gastos.example.org` |
| TripPanel | `TRIPPANEL_TABUP_SECRET_FILE` | Ruta de solo lectura al secreto de la integración |
| TabUp | `TABUP_TRIPPANEL_ORIGIN` | Origen de TripPanel sin ruta, por ejemplo `https://viajes.example.org` |
| TabUp | `TABUP_TRIPPANEL_SECRET_FILE` | Ruta al mismo secreto en TabUp |

También puedes definir `TRIPPANEL_TABUP_SECRET` y `TABUP_TRIPPANEL_SECRET` en los respectivos ficheros de entorno privados, en lugar de las variables `_FILE`. Configura una sola fuente por servicio. Restringe la lectura al propietario y evita volcar el entorno o la inspección completa de los contenedores. Mantén el valor fuera de las imágenes, la línea de órdenes y el código cliente.

Usa un secreto aleatorio independiente de las credenciales de OIDC, por ejemplo 32 bytes aleatorios codificados en hexadecimal. Los procesos leen de 32 a 256 bytes después de quitar espacios externos. Si se omiten el origen y las dos fuentes de secreto en cada servicio, la función permanece desactivada. La configuración incompleta detiene el arranque para evitar una integración parcial.

TripPanel firma la proyección de una operación para ambos orígenes, el emisor y el sujeto. Caduca en 30 segundos. El navegador la entrega por POST a `/api/trippanel`. No registres cuerpos de petición en el proxy. El cálculo y la marca de revisión proceden de TabUp. El identificador de envío sigue siendo el mismo al cambiar de grupo o renovar el secreto.

Para activar la integración, habilita primero la recepción en TabUp y después el envío en TripPanel. Para desactivarla, sigue el orden inverso. Antes de usar datos reales, comprueba el inicio de sesión en ambos dominios, el acceso de dos cuentas distintas, la conversión y la copia recuperable de cada volumen. No se requiere un cambio de esquema.
