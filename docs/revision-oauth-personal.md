# Conecta tu asistente · Revisión de producto

TripPanel v0.12.0, 14 de diciembre de 2026. La guía está desactivada por defecto. La revisión utiliza datos ficticios y se puede repetir sin acceder a producción.

## Recorrido

1. Abre un viaje y entra en **Asistentes**. En móvil, abre **Menú** primero. También puedes gestionar todas las conexiones en **Mis viajes → Asistentes**.
2. Elige **ChatGPT**, **Codex** o **Claude Code** para ver los pasos específicos. Si tu cliente admite un identificador de cliente público configurado a mano, pulsa **Otro asistente**. Copia la dirección de retorno desde el propio proveedor y confirma que coincide. El nombre es una etiqueta privada.
3. Copia el identificador y la URL del servidor en el cliente. El registro por sí solo no da acceso a ningún dato. El asistente inicia la conexión y TripPanel solicita consentimiento. Selecciona un viaje. Si se solicita lectura, es el único permiso que aparece marcado. Cada acceso dura una hora.
4. Pide al asistente la lista de viajes y pulsa **Comprobar conexión**. La guía distingue entre autorización concedida y primera petición autenticada. Si hay varias conexiones del mismo cliente, muestra la activa más reciente en la vista. En la vista de viaje solo se evalúan sus conexiones.
5. **Revocar** elimina una conexión. **Eliminar asistente** pide confirmación y elimina el registro personal con todos sus permisos y códigos pendientes en todos los viajes del usuario. Volver a registrarlo genera otro identificador.

## Alcance y límites

- Cada identidad puede tener hasta diez registros personales por proveedor de identidad, con una dirección por registro. Otra persona puede usar la misma dirección con su propio identificador.
- El cliente personal debe aceptar MCP por HTTP, un `client_id` público preconfigurado, autorización mediante código con PKCE S256 y la URL exacta de retorno. El destino puede ser un dominio HTTPS con ruta sencilla o una dirección de bucle local con puerto explícito. Se rechazan comodines, credenciales en la URL, parámetros, fragmentos y rutas ambiguas. TripPanel no descarga contenido de esa dirección.
- La opción personal no cubre clientes que solo admitan registro automático, exijan un secreto o cambien la dirección en cada conexión. El registro público sigue limitado a retornos preconfigurados. El nombre de un asistente personal lo proporciona el usuario y no certifica al proveedor.
- Codex usa el puerto 48191 y Claude Code el 48193. La guía fija el puerto de Codex en la sección OAuth de TripPanel. Un cliente ya configurado con otro puerto o un puerto ocupado requerirá ajustar la configuración. El servicio no emite un token de renovación al asistente.
- Queda por evaluar con usuarios la claridad del paso de copiar el identificador y la diferencia entre revocar y eliminar.

## Ejecución aislada

Desde el repositorio, tras instalar las dependencias, usa una base temporal y un entorno sin configuración de producción.

```sh
npm run build
directorio="$(mktemp -d)"
env -i PATH="$PATH" HOME="$directorio" TRIPPANEL_MCP_SELF_SERVICE=1 KAICORP_FOOTER_LINKS=0 ./trippanel --listen 127.0.0.1 --port 0 --db "$directorio/prueba.db"
```

La bandera activa los dos clientes de terminal y los registros personales, incluido el de ChatGPT. El servidor rechaza configuraciones contradictorias con `TRIPPANEL_MCP_CLIENTS`. Con la bandera ausente o en `0` sigue disponible el comportamiento anterior. Al apagarla, los clientes personales quedan suspendidos. Volver a encenderla puede reactivar accesos que sigan vigentes. Para invalidarlos de forma permanente usa la revocación. Al restaurar una copia se eliminan los registros personales junto con las autorizaciones.

## Evidencia local

| Prueba | Resultado |
| --- | --- |
| React, TypeScript y Go | Compilación, 21 pruebas de cliente, pruebas Go con detección de carreras y `go vet` correctos. |
| Separación de identidades | Dos usuarios con el mismo retorno tienen registros independientes. Comprobados el rechazo del retorno alterado, los límites, la denegación y la eliminación con código pendiente y token ya canjeado. |
| SDK oficial de MCP para Go | El identificador personal permite descubrir el servicio, autorizar y consultar un único viaje. El SDK recibe 401 después de revocar. |
| Portal de Account con GoTrue y PostgreSQL temporales | En Chromium y por HTTPS, una persona con dos viajes registra su asistente desde la guía, autoriza la lectura de uno y verifica la conexión. Al eliminar el registro, la misma llamada recibe 401. Se conservan la sesión web y las dos credenciales anteriores. |
| Chromium y WebKit | Sesión local y proveedor Account simulado. Alta, consentimiento, lectura, verificación, eliminación, estados de error, interfaz en español e inglés, modo oscuro y anchuras desde 320 px. Comprobaciones automáticas de accesibilidad con axe en Chromium. |
| Codex CLI 0.177.4 | Perfil temporal, inicio de sesión contra el servidor de revisión, retorno, canje con lectura y revocación. |
| Claude Code 2.1.283 en macOS | Inicio de sesión con identificador previo y con registro asistido. En cada modalidad, dos procesos posteriores conectaron y obtuvieron el inventario de herramientas con lectura. Tras revocar, HTTP 401. Cierre de los perfiles de prueba completado. |
| ChatGPT web en Safari | HTTPS temporal, registro personal, PKCE S256 y proveedor Account simulado. El plugin privado obtuvo exactamente un viaje ficticio con `list_trips`. Tras revocar, la segunda solicitud devolvió 401 y apareció la opción de reconectar. Plugin eliminado y túnel cerrado. |

### Hallazgos de la revisión final

- **Claude Code**. Al sustituir `HOME` por una carpeta vacía, el canje se completaba y otro proceso pedía iniciar sesión. Mantener el directorio personal habitual y aislar solo `CLAUDE_CONFIG_DIR` resolvió el problema en el Mac probado. Tras iniciar sesión, ejecuta `claude mcp get trippanel` desde el mismo proyecto en un proceso nuevo. El cliente negoció MCP 2025-11-25 tras probar una versión más reciente. Véanse la [configuración de MCP](https://code.claude.com/docs/en/mcp) y el [almacenamiento de credenciales](https://code.claude.com/docs/en/authentication).
- **ChatGPT**. La pantalla ofrecía registro dinámico y tres permisos marcados. La [guía específica](oauth-mcp.md#conectar-chatgpt-con-un-identificador-personal) reproduce la ruta de cliente público con `read` que se comprobó en Safari.
- **Descubrimiento y estado**. Una petición sin credenciales ni tipo JSON recibía 415. Ahora se anuncia el recurso protegido con 401 antes de validar JSON. Se conserva la validación completa de las llamadas con credenciales. Una respuesta de error ya no marca una conexión como verificada.
- **Recuperación**. Si la cuenta, el identificador o la dirección de retorno no coinciden, el navegador ofrece instrucciones sin revelar datos del registro. Al cancelar una eliminación se recupera el foco en el botón de origen.
- **Alcance**. El ensayo externo con ChatGPT terminó antes del ajuste de descubrimiento y de la guía específica. Esos cambios se probaron localmente, con pruebas de servidor, navegador y SDK. No se ha conectado ChatGPT a producción ni se ha esperado una hora real para que caduque un acceso. La caducidad se ensaya en el SDK forzando el vencimiento.

Para repetir las pruebas de navegador se necesitan Playwright, Chromium, WebKit y axe-core en el entorno de pruebas de la CI.

```sh
npm test
go vet ./...
go -C tests/mcpsdk test -count=1 ./...
go run ./cmd/webcheck assistant_setup_browser.cjs assistants_browser.cjs mcp_oauth_browser.cjs
TRIPPANEL_BROWSER=webkit go run ./cmd/webcheck assistant_setup_browser.cjs
go test ./internal/domain -count=1 -run '^TestAccountBrowser$' -args node tests/assistant_setup_browser.cjs
TRIPPANEL_BROWSER=webkit go test ./internal/domain -count=1 -run '^TestAccountBrowser$' -args node tests/assistant_setup_browser.cjs
```

El recorrido de navegador guarda capturas si `TRIPPANEL_PREVIEWS` apunta a un directorio existente. Los identificadores de esas capturas pertenecen a una base ficticia descartada tras la prueba.
