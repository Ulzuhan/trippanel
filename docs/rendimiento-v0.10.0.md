# Rendimiento de viajes con muchos tramos

El ensayo usa SQLite temporal, HTTP en bucle local y Playwright 1.66.0 en macOS ARM64. Abre un navegador sin interfaz de 360 × 800 píxeles y prepara dos viajes ficticios por API. Cada reserva tiene cuatro tramos de tren. Cada PDF ocupa 268.274 bytes y se genera a partir del billete de ejemplo con comentarios deterministas. No usa datos personales ni un servidor externo.

Para repetir el escenario de v0.10.0 en la candidata actual, ejecuta estos comandos desde la raíz del repositorio con Playwright y sus navegadores disponibles en el entorno.

```sh
go run ./cmd/webcheck performance_browser.cjs
TRIPPANEL_BROWSER=webkit go run ./cmd/webcheck performance_browser.cjs
```

## Resultados

Medianas en milisegundos. Se descarta la primera muestra de cada medida y se conservan siete, salvo el ZIP, con tres. Las lecturas HTTP llegan hasta recibir el último byte. La apertura y las búsquedas miden el trabajo del navegador hasta calcular la distribución del listado. Quedan fuera el pintado final, la latencia real de red, abrir el visor de archivos y escribir en disco.

| Motor y muestra | Tramos | PDF | API | Billete | ZIP | Abrir listado | Buscar «estacion» | Buscar un tren |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 160, inicial | 12 | 2 | 3 | 2 | 3 | 2 | 1 | 1 |
| Chromium 160, inicial | 320 | 32 | 10 | 2 | 22 | 26 | 19 | 1 |
| WebKit 27.2, inicial | 12 | 2 | 4 | 2 | 4 | 4 | 2 | 1 |
| WebKit 27.2, inicial | 320 | 32 | 10 | 3 | 19 | 50 | 38 | 2 |
| Chromium 160, optimizado | 12 | 2 | 2 | 2 | 3 | 2 | <1 | <1 |
| Chromium 160, optimizado | 320 | 32 | 9 | 2 | 20 | 10 | <1 | 1 |
| WebKit 27.2, optimizado | 12 | 2 | 3 | 3 | 4 | 3 | 1 | 1 |
| WebKit 27.2, optimizado | 320 | 32 | 11 | 3 | 21 | 18 | <1 | 1 |

El directorio repetía el formato de fechas y reconstruía todas las filas en cada pulsación. Al reutilizar el formateador, la apertura de 320 filas bajó de 26 a 10 ms en Chromium y de 50 a 18 ms en WebKit. «estacion» coincide con las 320 filas existentes. Ahora se conservan cuando coinciden también el orden y las identidades. Las medianas registradas como cero se expresan como menos de 1 ms por la resolución del reloj.

En el viaje grande, la API devolvió 320.239 bytes frente a los 8,6 MB del ZIP con los 32 PDF. El ensayo comprueba los recuentos, una búsqueda única, el tamaño de las descargas y la ausencia de contenido PDF en la vista JSON. Estas cifras sirven para comparar cambios locales. Falta medir con dispositivos físicos y redes móviles.
