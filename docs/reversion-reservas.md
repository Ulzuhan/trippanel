# Reservas al volver de v0.9.0 a v0.8.0

Una cancelación aprobada retira un tramo solo de TripPanel. Quienes podían consultarlo conservan su historial en **Cambios** al usar v0.9.0. El proveedor conserva la reserva original. Si varios tramos usaban el mismo PDF, cada viajero aún puede abrirlo desde un tramo activo autorizado. Ese archivo puede seguir mostrando el tramo retirado. Las descargas previas y los eventos ya importados por un servicio externo pueden quedar desactualizados.

## Qué cambia en SQLite

El primer arranque renombra la tabla de reservas a `booking_records` y añade la columna `cancelled` con valor inicial cero. SQLite actualiza las referencias originales durante el cambio de nombre. Una transacción incluye ese cambio y la instalación de la vista `bookings`, que conserva las columnas de la versión anterior y solo devuelve tramos activos. Los documentos, permisos y propuestas mantienen sus referencias y las filas originales conservan su orden.

Las operaciones de alta, corrección y borrado que ejecuta v0.8.0 sobre la vista se traducen a escrituras en la tabla mediante disparadores. Al borrar un viaje se retiran también los tramos archivados. Las migraciones futuras deben crear índices y claves foráneas sobre `booking_records` y dirigir allí cualquier escritura con `ON CONFLICT`. Las consultas de agenda, calendario, enlaces y recordatorios usan `bookings`.

## Procedimiento de retorno

1. Detén los procesos que escriben en la base. Antes de actualizar y antes de retroceder, conserva una [copia consistente de SQLite](../README.md) en almacenamiento privado.
2. Para volver a v0.8.0 usa la imagen anterior verificada con el mismo volumen y el arranque estricto `TRIPPANEL_REQUIRE_EXISTING_DB=1`. No hace falta modificar el esquema a mano. Arranca una única versión cada vez.
3. Comprueba en un viaje de prueba que la agenda y el calendario omiten el tramo retirado, que el enlace directo al billete devuelve 404 y que se puede corregir otro tramo. El historial de la cancelación y los nuevos adjuntos requieren v0.9.0. La versión anterior no puede aprobar las nuevas propuestas locales. Un aviso de cancelación pendiente de envío puede caducar o descartarse durante el retorno.
4. Al reactivar v0.9.0 comprueba las propuestas pendientes, los permisos y las modificaciones realizadas durante el retorno. Si el arranque o la comprobación de integridad falla, conserva la base y sus diarios para diagnóstico y sigue el [procedimiento de recuperación en un destino nuevo](autoalojamiento.md). Una restauración anterior a la cancelación recupera el estado que tenía la reserva en esa fecha. Revisa también altas, bajas y permisos posteriores a la copia.

## Ensayo reproducible con datos ficticios

El [procedimiento archivado de v0.9.0](https://github.com/Ulzuhan/trippanel/blob/v0.9.0/docs/reversion-reservas.md) documenta la vuelta a v0.8.0 para esa versión. Para ensayar la candidata de v0.11.0 usa la imagen de v0.10.0 fijada en [release/rollback-image](../release/rollback-image).

```sh
npm run build:web
go test ./internal/domain -run 'Test(Booking|LiveBackupRestore)'
go run ./cmd/webcheck reservation_review_browser.cjs
TRIPPANEL_REVIEW_BROWSER=webkit go run ./cmd/webcheck reservation_review_browser.cjs
podman build --format docker -t localhost/trippanel:local .
podman pull "$(cat release/rollback-image)"
go run ./cmd/imagecheck --engine podman --arch arm64 --candidate localhost/trippanel:local --previous "$(cat release/rollback-image)"
```

En Linux x86-64 cambia `arm64` por `amd64`. El [ensayo de imágenes](../cmd/imagecheck/main.go) alterna las dos versiones sobre un volumen temporal y verifica por separado la copia y la restauración. La [prueba de navegador](../tests/reservation_review_browser.cjs) comprueba la comparación, la recuperación de una respuesta perdida, la confirmación y el aviso de duplicados.
