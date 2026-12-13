# Reservas al volver de v0.9.0 a v0.8.0

Una cancelación aprobada retira un tramo solo de TripPanel. Quienes podían consultarlo conservan su historial en **Cambios** al usar v0.9.0. El proveedor conserva la reserva original. Si varios tramos usaban el mismo PDF, cada viajero aún puede abrirlo desde un tramo activo autorizado. Ese archivo puede seguir mostrando el tramo retirado. Las descargas previas y los eventos ya importados por un servicio externo pueden quedar desactualizados.

## Qué cambia en SQLite

El primer arranque renombra la tabla de reservas a `booking_records` y añade la columna `cancelled` con valor inicial cero. SQLite actualiza las referencias originales durante el cambio de nombre. Una transacción incluye ese cambio y la instalación de la vista `bookings`, que conserva las columnas de la versión anterior y solo devuelve tramos activos. Los documentos, permisos y propuestas mantienen sus referencias y las filas originales conservan su orden.

Las operaciones de alta, corrección y borrado que ejecuta v0.8.0 sobre la vista se traducen a escrituras en la tabla mediante disparadores. Al borrar un viaje se retiran también los tramos archivados. Las migraciones futuras deben crear índices y claves foráneas sobre `booking_records` y dirigir allí cualquier escritura con `ON CONFLICT`. Las consultas de agenda, calendario, enlaces y recordatorios usan `bookings`.

## Procedimiento de retorno

1. Detén los procesos que escriben en la base. Antes de actualizar y antes de retroceder, conserva una [copia consistente de SQLite](../README.md) en almacenamiento privado.
2. Para volver a v0.8.0 usa la imagen anterior verificada con el mismo volumen y el arranque estricto `TRIPPANEL_REQUIRE_EXISTING_DB=1`. No hace falta modificar el esquema a mano. Arranca una única versión cada vez.
3. Comprueba en un viaje de prueba que la agenda y el calendario omiten el tramo retirado, que el enlace directo al billete devuelve 404 y que se puede corregir otro tramo. El historial de la cancelación y los nuevos adjuntos requieren v0.9.0. La versión anterior no puede aprobar las nuevas propuestas locales. Un aviso de cancelación pendiente de envío puede caducar o descartarse durante el retorno.
4. Al reactivar v0.9.0 comprueba las propuestas pendientes, los permisos y las modificaciones realizadas durante el retorno. Si el arranque o la comprobación de integridad falla, conserva la base y sus diarios para diagnóstico y sigue el [procedimiento de recuperación en un destino nuevo](despliegue-kaicorp.md). Una restauración anterior a la cancelación recupera el estado que tenía la reserva en esa fecha. Revisa también altas, bajas y permisos posteriores a la copia.

## Ensayo reproducible con datos ficticios

Con las dependencias de pruebas instaladas, ejecuta desde la raíz del repositorio

```sh
anterior=$(mktemp -d)
git archive v0.8.0 | tar -x -C "$anterior"
python3 tests/reservation_rollback.py --previous "$anterior"
python3 -m unittest discover -s tests -p test_reservation_review.py
python3 tests/web_browser.py reservation_review_browser.cjs
TRIPPANEL_REVIEW_BROWSER=webkit python3 tests/web_browser.py reservation_review_browser.cjs
```

[El ensayo de retorno](../tests/reservation_rollback.py) arranca servidores locales en secuencia con la misma base temporal. Crea viajes en v0.8.0, retira un vuelo y todos los tramos de un segundo viaje en v0.9.0, y vuelve a la versión anterior. Comprueba permisos, billete común, calendario, una propuesta pendiente, alta y corrección y el borrado de un viaje sin tramos activos. Restaura una copia independiente, abre v0.9.0 y verifica los datos y las claves foráneas.

[Las pruebas del servidor](../tests/test_reservation_review.py) cubren también el fallo de la migración antes de crear la vista, los reintentos concurrentes, los avisos, la bandeja y los permisos MCP. [La prueba de navegador](../tests/reservation_review_browser.cjs) comprueba la comparación, una respuesta perdida, la confirmación y el aviso de duplicados en español e inglés a 320 píxeles. El ensayo usa procesos de Python y navegadores locales. La verificación de la imagen de producción y las pruebas con dispositivos físicos se realizan por separado.
