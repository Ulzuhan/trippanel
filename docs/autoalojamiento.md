# Autoalojar TripPanel

Sigue el [arranque con Podman o Docker](../README.md#ejecutar-con-podman-o-docker) para probar la aplicación en tu equipo. El modo local da acceso a los datos a quien pueda abrir el servicio. Mantén el puerto en la interfaz de bucle local hasta que hayas configurado el acceso autenticado y HTTPS.

## Servidor web

Vite compila el cliente React durante la construcción. Un solo proceso `trippanel` escucha en el puerto 8765 y sirve los recursos locales, la API, la identidad y MCP. Go gestiona SQLite, las tareas de correo y las notificaciones. Conserva el origen público y la cabecera `Host` en el proxy inverso para las sesiones y los retornos de Account.

Para actualizar integraciones externas, cambia el comando del receptor de correo a `trippanel inbound` y los de recuperación a `trippanel backup` y `trippanel restore`. Conserva los argumentos, el volumen y sus permisos. Los ejemplos del [manual](../README.md) indican las rutas. Tras el primer arranque con una base válida, `TRIPPANEL_REQUIRE_EXISTING_DB=1` evita inicializar por error un volumen vacío.

El comando `trippanel sonda` comprueba `/healthz` en el puerto predeterminado. Cuando Go recibe SIGTERM, deja terminar las solicitudes en curso antes de cerrar SQLite. Si despliegas una imagen nueva, revisa tanto la sonda como el inicio de sesión y la carga de `/horizon.js`. La guía [de aceptación](aceptacion-v0.11.0.md) distingue los ensayos locales de la publicación.

## Datos y recuperación

El contenedor escribe la base SQLite y los documentos en `/data`. Monta un volumen persistente con permisos de escritura para el usuario de la imagen. Comprueba `/healthz` y vuelve a abrir un viaje de prueba tras reiniciar. Si tu versión admite `TRIPPANEL_REQUIRE_EXISTING_DB`, actívalo con el valor `1` después de inicializar el volumen para evitar que se cree otra base al perder el montaje.

Antes de actualizar, guarda la referencia de la imagen instalada y una copia recuperable de los datos. Ensaya la recuperación en un volumen separado. Para sustituir el volumen, detén la aplicación y los procesos que entreguen correo. Comprueba los permisos y abre un documento de prueba antes de reanudar las escrituras. Consulta en el [README](../README.md) los comandos de copia y las opciones disponibles en tu versión.

## Identidad

Para usar el modo Account, registra un cliente confidencial con el retorno HTTPS exacto de tu instancia. Configura estas variables en un archivo de entorno privado, fuera del repositorio.

| Variable | Uso |
| --- | --- |
| `TRIPPANEL_AUTH_MODE` | `account` |
| `TRIPPANEL_OIDC_ISSUER` | URL HTTPS del emisor configurado |
| `TRIPPANEL_OIDC_CLIENT_ID` | Identificador del cliente |
| `TRIPPANEL_OIDC_CLIENT_SECRET` | Secreto entregado por el emisor |
| `TRIPPANEL_OIDC_REDIRECT_URI` | Por ejemplo, `https://viajes.example.org/api/auth/callback` |
| `TRIPPANEL_OIDC_REQUIRED_GROUP` | Grupo al que se concede acceso |
| `TRIPPANEL_ACCOUNT_URL` | Enlace opcional al portal de cuenta |

Comprueba con dos cuentas de prueba que el grupo se exige y que una invitación concede acceso únicamente al viaje elegido. Para permitir que cada persona conecte sus asistentes, añade `TRIPPANEL_MCP_SELF_SERVICE=1` al entorno privado de TripPanel y vuelve a crear el contenedor. Revisa la [guía de OAuth](oauth-mcp.md) antes de combinar esta opción con clientes preconfigurados.

## Correo y avisos

Copia solo las plantillas de `deploy/` que necesites y sustituye los valores de ejemplo fuera del repositorio. El correo saliente usa un servidor SMTP con TLS. Comprueba la entrega a una dirección propia antes de habilitar recordatorios. Para IMAPS usa una clave de 32 bytes aleatorios codificada en base64. Conserva la clave separada de los datos y pruébala al restaurar.

Las versiones con Web Push requieren una clave privada P-256 en `TRIPPANEL_PUSH_PRIVATE_KEY` y un contacto `mailto:` en `TRIPPANEL_PUSH_CONTACT`. Verifica la suscripción y la baja con el navegador que vaya a recibir los avisos.

## Copias protegidas en el dispositivo

Esta función se ofrece en un contexto seguro con acceso a IndexedDB, Cache Storage, Web Crypto y service workers. Usa HTTPS para los teléfonos que se conectan al servidor. En el equipo que lo ejecuta puedes usar `http://127.0.0.1`. Mantén la aplicación en la raíz del origen y sirve `/push-worker.js` como JavaScript sin redirección. Las notificaciones se activan por separado.

Entrega juntos el servidor y la carpeta `web/` generada por `npm run build:web`. El proceso de compilación copia PDF.js, su licencia y el worker de PDF y calcula el resumen de los recursos del visor. Si un proxy modifica los bytes o mezcla dos compilaciones, la preparación se detiene. El proxy debe conservar los tipos de contenido y las cabeceras de privacidad del servidor. [Comprobaciones y recuperación](copia-sin-conexion.md).

## Mapa y rutas

El fondo local funciona sin proveedor de calles. Antes de habilitar `TRIPPANEL_STREET_TILES`, revisa las condiciones del proveedor elegido. Al pedir el mapa el navegador le comunica la dirección IP y la zona consultada.

Para calcular tiempos de conducción, configura juntos `TRIPPANEL_OSRM_URL` y `TRIPPANEL_OSRM_DATASET` con el origen privado del motor OSRM y la edición de sus datos. Comprueba una ruta dentro de la cobertura. Deja ambas variables vacías para trabajar con estimaciones manuales.

## Comprobar la procedencia de las imágenes

Las imágenes publicadas hasta v0.10.0 conservan sus digests y atestaciones originales. Para esas versiones, [la tabla de publicaciones](../cmd/release/published.json) permite verificar qué ejecución compiló cada etiqueta. Los controles de publicación comprueban la identidad de la ejecución y usan la revisión original para validar la procedencia de la imagen de retorno. Las versiones posteriores usan directamente el commit de su etiqueta.

Para conectar asistentes, sigue la [guía de OAuth para MCP](oauth-mcp.md).
