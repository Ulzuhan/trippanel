# Viajes compartidos · KaiCorp Labs

**Cada persona reserva por su cuenta. Todo el grupo consulta el mismo plan.**

Propuesta de una herramienta para reunir vuelos, ferries, estancias y traslados en una agenda visual. Se puede aportar una reserva a mano, desde un documento o con un asistente compatible. El producto distingue una oferta de un cambio confirmado y muestra a quién afecta.

**Estado:** concepto y documentación; todavía no hay una aplicación funcional. `kaicorp-travel` es el nombre técnico provisional.

| Vista | Para qué sirve |
| --- | --- |
| **Hoy** | Consultar el próximo tramo, el billete y cómo llegar. |
| **Viaje** | Ver la agenda propia o la del grupo, y consultar reservas y mapa. |
| **Cambios** | Comparar horarios, revisar fuentes y detectar conexiones afectadas. |

## Documentación

- [Ficha de producto y fases](docs/producto.md)
- [Benchmark y plan de implementación](docs/benchmark-y-plan.md)
- [Prueba de aceptación](docs/prueba-de-aceptacion.md) y [datos ficticios](fixtures/replay-viaje.json)

![Tres maneras de aportar reservas a un mismo itinerario](docs/visuals/flujo.svg)

![Maqueta de Hoy y Cambios con datos ficticios](docs/visuals/hoy-y-cambios.svg)

La meta es un producto autoalojable y de código abierto. La licencia y la decisión entre extensión de TREK o aplicación propia siguen pendientes. No hay permisos, credenciales ni datos de viajes reales en el repo.
