# OAuth para clientes MCP

## Activar un cliente en una instalación

El operador configura `TRIPPANEL_MCP_CLIENTS` en el entorno privado del servicio y aplica el cambio al contenedor. Cada clave identifica un cliente público. Cada valor es el retorno exacto proporcionado por ese cliente. Este ejemplo de fichero de entorno utiliza clientes ficticios.

```dotenv
TRIPPANEL_MCP_CLIENTS={"agenda":"https://agenda.example/retorno","lector":"http://127.0.0.1:8312/return"}
```

Usa un identificador de 1 a 60 letras ASCII, dígitos, puntos, guiones o guiones bajos. El retorno debe incluir una ruta y usar HTTPS. Para un cliente de escritorio en bucle local se admite HTTP. El puerto forma parte de la coincidencia. Fija el puerto en el cliente antes de registrar su retorno. Se rechazan comodines, parámetros de consulta, fragmentos e identificadores duplicados. Verifica que el cliente controle el destino y que este no reenvíe la respuesta a terceros.

Al retirar una entrada, los tokens de ese cliente dejan de funcionar mientras su registro no esté disponible. Para invalidarlos definitivamente, revoca también las conexiones desde **Asistentes**. Sin clientes configurados, se ocultan los endpoints de OAuth y siguen funcionando las credenciales manuales.

## Descubrimiento y registro asistido

El recurso protegido es la URL pública de TripPanel con la ruta `/mcp`. El cliente usa Streamable HTTP. El servidor devuelve un desafío HTTP 401 con `resource_metadata` y el permiso inicial `read`. Publica los mismos metadatos en `/.well-known/oauth-protected-resource/mcp` y `/.well-known/oauth-protected-resource`. El emisor publica sus endpoints en `/.well-known/oauth-authorization-server`. Sigue el [flujo de autorización de MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization).

- **Con identificador conocido**, el cliente usa su `client_id` y su retorno registrado.
- **Sin identificador**, si el cliente implementa [registro dinámico de OAuth](https://www.rfc-editor.org/rfc/rfc7591.html), puede recuperar su identificador enviando `POST /oauth/register` con contenido JSON. Se admite un único retorno exacto que corresponda a un solo identificador. Si varios clientes comparten ese retorno, usa el identificador conocido.

```json
{
  "redirect_uris": ["https://agenda.example/retorno"],
  "grant_types": ["authorization_code"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none",
  "scope": "read"
}
```

Una coincidencia devuelve HTTP 201 con el identificador autorizado y los metadatos que acepta el servidor. El registro no crea clientes, conexiones ni permisos. Los nombres, logotipos y direcciones de metadatos que envíe el visitante se ignoran. Un retorno desconocido o ambiguo devuelve `invalid_redirect_uri`. Un método de autenticación con secreto, un permiso desconocido o una modalidad incompatible devuelve `invalid_client_metadata`. Solo se concede `authorization_code`, aunque el SDK pida también `refresh_token` por defecto.

## Consentimiento y canje

El cliente abre `/oauth/authorize` con `response_type=code`, identificador, retorno, `state`, `resource` igual a la URL completa de `/mcp` y PKCE S256. Elige los permisos que necesite entre `read`, `contribute` y `review`. La página muestra la identidad registrada, el retorno y los viajes donde el viajero puede conceder al menos uno de los permisos solicitados. Tras elegir viaje se pueden desmarcar permisos. Solo la lectura viene marcada, si se ha solicitado. Al cambiar de viaje se desmarcan los permisos de escritura. La confirmación requiere al menos un permiso y el servidor comprueba el subconjunto elegido contra la petición y el papel actual. En instalaciones con Account, se confirma de nuevo la identidad antes de emitir el código.

La respuesta al retorno incluye `state`, `iss` y un código de un solo uso válido 90 segundos, o `error=access_denied` si se deniega. El cliente canjea el código mediante `POST /oauth/token` como formulario con `grant_type=authorization_code`, `client_id`, `redirect_uri`, `resource`, `code` y `code_verifier`. El token Bearer da acceso durante una hora a un único viaje. Los permisos efectivos siguen sujetos al papel actual del viajero. El servidor comprueba la pertenencia al viaje en cada llamada.

La renovación exige un nuevo consentimiento. El acceso renovable interno de Account nunca se entrega al cliente. Para ampliar ese plazo habría que definir la revocación de toda la familia de tokens y demostrar la detección de reutilización con rotación o vinculación al cliente, como indica [RFC 9700, sección 4.14](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14). Se mantiene el límite de una hora.

## Cómo conectar y revocar

En una pantalla estrecha, abre **Menú → Asistentes**. En escritorio, pulsa **Asistentes** en la cabecera. Desde un viaje se ven también las claves de cuenta con sus permisos efectivos para ese viaje. **Revocar en todos los viajes** retira esa clave en toda la cuenta. **Mis viajes → Asistentes** muestra todas las conexiones de la persona.

Pulsa **Copiar URL**. Usa esa dirección en el cliente MCP. Inicia allí la conexión, revisa el retorno, elige viaje y permisos en TripPanel y confirma. Al volver a la aplicación comprueba en **Tus conexiones** el nombre, tipo de acceso, viaje, permisos actuales, caducidad y último uso. **Revocar** quita el acceso inmediatamente. El servidor rechaza la siguiente petición con HTTP 401. La vista se actualiza al volver a la pestaña y cada minuto mientras está visible.

- Una conexión **limitada** muestra los permisos que conserva la persona. Si la lista pierde la conexión con el servidor, vuelve a comprobarla cuando recuperes la red.
- Una conexión **suspendida** puede requerir una invitación al viaje o que el operador reponga el registro del cliente. Si quieres evitar que se reactive al recuperar el acceso, revócala. Cuando puedas volver a autorizar, **Reconectar** muestra la URL y los pasos que debes completar desde el cliente.
- Las **caducadas** pueden verse hasta 24 horas después de vencer, si todavía no se han limpiado. **Quitar** retira la entrada del listado.
- Una clave manual dura 30 días y se muestra una vez. Al crearla desde **Opciones avanzadas** se indica si abarca un viaje o todos, incluidos los futuros. Con aportación el asistente elige quién puede ver los documentos que añade. Con borrado puede completar por sí mismo los dos pasos para eliminar viajes de los que eres propietario.

## Interoperabilidad comprobada

El ensayo del SDK de Go se ha repetido el 14 de diciembre de 2026 contra el servidor nativo de la v0.11.0. Los resultados de las CLI corresponden a la instalación anterior del 13 de diciembre.

| Cliente | Resultado local | Límites |
| --- | --- | --- |
| Codex CLI 0.177.4 en macOS | Registro asistido, PKCE y retorno fijo en `127.0.0.1`. Otro proceso vio solo `list_trips`, `get_itinerary` y `get_changes`. Revocar, forzar la caducidad o perder el viaje dejó el inventario vacío con HTTP 401. Denegar evitó el canje y la creación de credenciales. | Se consultó [el inventario del servidor de Codex](https://developers.openai.com/codex/app-server/) con cuatro perfiles temporales. No se envió el viaje a un modelo. |
| Claude Code 2.1.283 en Linux ARM64 | Con registro asistido y con identificador previo, solicitó tres permisos y se le concedió lectura. `claude mcp get` conectó desde un proceso nuevo y TripPanel registró el uso. Después de revocar se recibió HTTP 401 en los dos casos. | Contenedor sin red externa con puerto de retorno fijo en `localhost`. Sin ensayo de Claude web. |
| Claude Code 2.1.283 en macOS con perfil temporal | Con identificador previo completó el canje y anunció la autenticación. Un proceso nuevo indicó `Needs authentication` sin usar el token. Con registro asistido falló al recuperar los datos del cliente antes del canje. | No se pudo verificar la persistencia en este entorno. Se desconoce la causa. Una confirmación al iniciar sesión no basta para acreditar la conexión. |
| SDK oficial de Go 1.7.0 | Prerregistro, registro asistido, PKCE y lectura de un solo viaje. Revocar, forzar la caducidad o retirar el acceso al viaje produjo HTTP 401. El cliente pidió un nuevo consentimiento y la denegación no creó otra credencial. | Ensayo local con una sesión de navegador simulada. También se probaron dos asistentes con permisos distintos, reservas, correos, aprobaciones y gestión de viajes. |
| ChatGPT | Pendiente de ensayo con un servidor HTTPS accesible y el retorno que indique la configuración de la aplicación | No se debe suponer una dirección de retorno. Comprueba el valor exacto en la [guía de autenticación de OpenAI](https://developers.openai.com/apps-sdk/build/auth/). |

### Comprobación pendiente con ChatGPT

La [prueba de descubrimiento](../internal/domain/auth_test.go) configura un origen HTTPS ficticio, compara el recurso con la dirección completa de `/mcp` y comprueba que el retorno de denegación conserve `state` e identifique al emisor con `iss`. Es una prueba del contrato del servidor local. No interviene ChatGPT ni se establece una sesión TLS con ese dominio.

Para el [ensayo real con ChatGPT](https://developers.openai.com/apps-sdk/deploy/connect-chatgpt/) hace falta un servidor de prueba HTTPS accesible. Copia el retorno indicado al configurar la aplicación, regístralo en el servicio y verifica si el cliente acepta identificador previo o registro asistido, sin secreto. TripPanel no admite documentos de metadatos de cliente (CIMD) ni emite tokens de renovación. Verifica la lectura de un único viaje ficticio, la denegación, la caducidad y la revocación antes de anunciar compatibilidad.

### Ejemplos para un operador

Se usaron puertos fijos en un laboratorio con datos ficticios. Los identificadores son ejemplos. Registra únicamente los clientes previstos en tu instalación. `localhost` y `127.0.0.1` se comparan literalmente.

```dotenv
TRIPPANEL_MCP_CLIENTS={"codex-test":"http://127.0.0.1:48191/callback","claude-test":"http://localhost:48193/callback"}
```

Para configurar un perfil de Codex manualmente, adapta el ejemplo de `config.toml` a tu instalación. El puerto es una opción global del perfil, así que comprueba los demás conectores antes de cambiarlo.

```toml
mcp_oauth_callback_port = 48191

[mcp_servers.trippanel]
url = "https://viajes.example/mcp"
```

Inicia el flujo con `codex mcp login trippanel --scopes read --oauth-client-registration dcr`.

En [Claude Code](https://code.claude.com/docs/en/mcp), sustituye la dirección por la de tu instalación y utiliza el identificador registrado. Para probar el registro asistido en un segundo perfil limpio, omite `--client-id claude-test` y conserva `--callback-port 48193`. Comprueba el estado desde un proceso nuevo.

```sh
claude mcp add --transport http trippanel https://viajes.example/mcp --client-id claude-test --callback-port 48193
claude mcp login trippanel
claude mcp get trippanel
```

Para comprobar una instalación gestionada, aplica el fichero de entorno mediante el procedimiento de configuración del contenedor. Confirma la salud del servicio, los dos documentos de descubrimiento y el emisor público esperado antes de autorizar. Verifica con un viaje ficticio que solo aparece el viaje permitido y que la revocación impide una segunda lectura. La publicación del código por sí sola no añade clientes.

## Verificación local

Ejecuta estas pruebas desde la raíz del repositorio. Usan bases de datos temporales y viajes ficticios. El [ensayo del SDK de Go](../tests/mcpsdk/client_test.go) tiene un módulo propio para mantener sus dependencias fuera del servidor. La prueba simula la interacción con el formulario de consentimiento. El cliente oficial realiza el descubrimiento, el registro, el intercambio del código y las llamadas a herramientas por HTTP local.

```sh
go test ./internal/domain -count=1 -run '^Test(ExistingAccount|Registration|OAuth|MCP|AccountSession)' -v
go -C tests/mcpsdk test -count=1 -v ./...
```

Las [pruebas de herramientas](../tests/mcpsdk/tools_test.go) usan dos sesiones independientes. Verifican qué puede hacer cada asistente, la confirmación de cambios, la privacidad de los adjuntos, la importación de correos y el borrado de un viaje en dos pasos. Las [pruebas en navegador](../tests/mcp_oauth_browser.cjs) recorren el consentimiento real de React con Chromium y WebKit en la CI.

### Ensayo con Account y GoTrue

El [ensayo de identidad](../cmd/accountcheck/gotrue.go) necesita PostgreSQL disponible en el equipo y el binario de Supabase Auth fijado en [la CI](../.github/workflows/ci.yml). Indica su ruta con `--auth-bin`.

```sh
go run ./cmd/accountcheck --auth-bin /ruta/al/binario/gotrue
```

El comando levanta un clúster de PostgreSQL temporal y prueba las claves manuales y OAuth. Comprueba su revocación y fuerza la siguiente comprobación del grupo de Account en la base de pruebas. En uso normal se revisa cada 15 minutos de actividad. Al salir del grupo se suspende el acceso en esa comprobación. Volver al grupo no reactiva una credencial suspendida. La renovación interna de Account conserva el límite de una hora del token que recibe el cliente OAuth.
