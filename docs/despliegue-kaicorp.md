# Despliegue de TripPanel en KaiCorp Labs

La [ficha de TripPanel](https://github.com/Ulzuhan/kaicorplabs-landing/pull/4) está en revisión para la imagen que sirve la portada de KaiCorp Labs. El repositorio de TripPanel incluye el generador de alta en CD v2. La referencia para el servicio es **DocDrop**, que también conserva documentos privados y ya figura entre las aplicaciones con CD v2 habilitado. La portada se publica por separado. El 3 de diciembre de 2026 se publicó `v0.2.0` desde `0fa865d`. El verificador de CD v2 comprobó la procedencia de los dos índices OCI y su lectura anónima. La web de esta versión se instaló en acceso privado con SQLite persistente. Quedan pendientes el acceso con Account, el alta en CD v2 y el anuncio en el catálogo. [Tag v0.2.0](https://github.com/Ulzuhan/trippanel/tree/v0.2.0) · [Ejecución de publicación](https://github.com/Ulzuhan/trippanel/actions/runs/47111190466)

| Imagen de v0.2.0 | Índice OCI firmado | Uso previsto en KaiCorp |
| --- | --- | --- |
| `ghcr.io/ulzuhan/trippanel:0.2.0` | `sha256:7f50b552e66a132808f3a465e7a9b568af14146a1452e5e7b19e2d3e42ecb843` | Web con SQLite, 384 MiB, sin swap. |
| `ghcr.io/ulzuhan/trippanel-routing:0.2.0` | `sha256:c4a4ff45d688fa07e85d6204daedea80a8bed999fec24ea91fdaeceefa0377f9` | Piloto de rutas opcional. |

El 4 de diciembre de 2026 se publicó `v0.2.1` desde `82c168e`. El
verificador de KaiCorp cotejó las etiquetas `0.2.1` de la web y del motor
en GHCR con sus índices atestados y con sus manifiestos ARM64 y AMD64.
Ambas arquitecturas de la web declaran el índice de `v0.2.0` como versión
de retorno. Para una instalación nueva se puede usar el digest del README.
La actualización del servicio de KaiCorp es manual. [Instalación con Podman o Docker](../README.md#ejecutar-con-podman-o-docker) · [Publicación de v0.2.1](https://github.com/Ulzuhan/trippanel/actions/runs/47232607544)

Para aceptar el paso de `v0.2.0` a `v0.2.1`, abre **Cómo llegar** en
la recogida y en la devolución del coche. Cada cita debe llevar a su oficina.
Antes de actualizar, crea un vuelo ficticio cuyo número repita el
localizador privado. En `v0.2.1`, guarda otro vuelo solo con localizador.
Tras volver a `v0.2.0`, comprueba que el titular conserva las dos referencias
y que ambas quedan fuera del calendario compartido. [Guion de aceptación de v0.2.1](https://github.com/Ulzuhan/trippanel/blob/v0.2.1/docs/prueba-de-aceptacion.md)

## Qué prepara el repositorio de la aplicación

El CI prueba la aplicación y el motor de rutas en runners nativos AMD64 y ARM64. Construye, ensaya y escanea cada imagen, y conserva sus capas, inventario de software y procedencia. Después genera un índice OCI por paquete y ensaya la promoción de ambos en un registro temporal con TLS. El tag estable de un commit en `main` vuelve a ejecutar ese CI. El workflow publica los mismos índices en GHCR y comprueba una atestación de GitHub por digest antes de asignar las etiquetas de versión. [CI](../.github/workflows/ci.yml) · [Publicación](../.github/workflows/docker.yml)

| Entrega | Criterio para TripPanel |
| --- | --- |
| CI en PR y en el commit de la release | Probar los permisos por reserva, el replay y la persistencia con datos ficticios. Construir en runners nativos de GitHub para `linux/amd64` y `linux/arm64`. Antes de publicar, Trivy debe bloquear las imágenes con vulnerabilidades HIGH o CRITICAL que tengan corrección disponible. La imagen debe arrancar sin privilegios, con raíz de solo lectura y los directorios de datos declarados. |
| Vuelta atrás con datos actuales | A partir de la segunda release, arrancar la anterior por digest, crear el viaje, pasar a la candidata y aprobar el cambio de horario. Volver a la anterior sobre los mismos datos. Comprobar el horario actualizado, el historial, los permisos y los bytes del PDF. Grabar la referencia completa de la imagen anterior ensayada en la etiqueta OCI propuesta `io.kaicorp.trippanel.rollback-image`. |
| Publicación por tag | Sobre un commit de `main` con CI verde, el tag Git `vX.Y.Z` dispara `.github/workflows/docker.yml`. Publicar en GHCR con la etiqueta `X.Y.Z` y generar una atestación de procedencia para el digest del índice OCI. Se promueven los mismos bytes que pasaron las pruebas. La ficha de infra debe identificar también `.github/workflows/ci.yml`. |
| Política por release | Declarar `release/deploy.json` en el commit etiquetado. Usar `{"deploy":"auto"}` para una versión compatible y, por ejemplo, `{"deploy":"manual","reason":"La versión anterior no puede leer el nuevo esquema"}` cuando el cambio requiere una ventana supervisada. |

El patrón de publicación y sus permisos se pueden consultar en el [CI de DocDrop](https://github.com/Ulzuhan/docdrop/blob/e25eaee86cb7f04b6bbc92722f33e717f898d3ee/.github/workflows/ci.yml) y en su [workflow de publicación](https://github.com/Ulzuhan/docdrop/blob/e25eaee86cb7f04b6bbc92722f33e717f898d3ee/.github/workflows/docker.yml).

En la publicación de `v0.2.1`, los runners ARM64 y AMD64 ya incluían
Skopeo. Un trabajo de imagen agotó sus 45 minutos y hubo que reintentar
la promoción cuando quedó detenida al preparar el paquete. Para las
siguientes entregas, los trabajos de imagen, validación del tag, atestación
y promoción usan el Skopeo disponible en el runner. Si falta, lo instalan
desde Ubuntu. El paso de preparación tiene un límite de cinco minutos.
En Ubuntu 24.04 ARM64 se comprobó la instalación desde cero y una segunda
ejecución con Skopeo instalado y sin permisos para usar APT.
[Trabajo que agotó su tiempo](https://github.com/Ulzuhan/trippanel/actions/runs/47232607544/job/144705531693) ·
[Promoción completada](https://github.com/Ulzuhan/trippanel/actions/runs/47232607544/job/144761134827)

## Qué hace el CD v2

1. Cada cinco minutos el reconciliador del host busca el siguiente tag de versión. Espera si su publicación está en curso. Si todas las ejecuciones de publicación de ese tag han fallado, avisa y pasa al siguiente. Para admitir una imagen comprueba el commit en `main`, la publicación del tag, el CI configurado, el digest del índice, el manifiesto ARM64 y la atestación emitida por el workflow de confianza para ese tag y commit.
2. Un parche o una versión menor puede entrar en automático cuando la ficha y la release lo permiten, el servicio está habilitado en el host y la imagen anterior ensayada coincide con la activa. La primera transición desde una base sin release, una versión mayor, una release marcada manual o una pareja de imágenes distinta requieren intervención.
3. Antes del corte descarga por digest y comprueba que el contenedor activo coincide con la ficha. Bajo bloqueo, prepara la candidata, detiene al escritor, copia los datos y arranca la nueva imagen. Solo tras pasar las sondas local y pública y verificar un único escritor actualiza el identificador que usará el lanzador al arrancar.
4. Si el relevo falla, recupera la anterior con los **datos actuales**, bloquea el servicio para revisión y avisa por Hermes. La copia previa queda disponible para una restauración decidida por el operador. En el ensayo de TripPanel se debe verificar que un cambio de vuelo ya confirmado sobrevive a la vuelta atrás.

El workflow de infraestructura prueba el motor y las fichas. El corte lo ejecuta el reconciliador instalado en el host. El verificador actual consulta los tags públicos, la atestación pública y GHCR con acceso de lectura anónimo. Esta disponibilidad forma parte del alta de la versión alojada. [Verificación de releases](https://github.com/Ulzuhan/kaicorplabs-infra/blob/cc3581c0a47bb7dd3b5c8a360907d799c0516512/deploy/cd/github.py) · [Runbook de CD v2](https://github.com/Ulzuhan/kaicorplabs-infra/blob/cc3581c0a47bb7dd3b5c8a360907d799c0516512/runbooks/cd-v2.md) · [CI de infraestructura](https://github.com/Ulzuhan/kaicorplabs-infra/blob/cc3581c0a47bb7dd3b5c8a360907d799c0516512/.github/workflows/cd-v2.yml)

El plan aprobado el 2 de diciembre incorpora una etapa antes de crear el tag. Propone un PR semanal de versión para parches y menores de Renovate que hayan pasado la CI y el periodo de espera. Un commit humano desde el último tag reserva la release para revisión manual. PixelForge es el piloto. TripPanel sigue el contrato por tag y su primera instalación requiere un corte supervisado. El ensayo con la revisión `c1ffe90` del motor comprobó el corte, la copia, el pin de la candidata y la recuperación del pin anterior. [Plan de releases de dependencias](https://github.com/Ulzuhan/kaicorplabs-infra/blob/c1ffe9024c8be00f70ad148247e17ebb0e7655eb/historia/47-plan-actualizaciones-automaticas.md) · [Ensayo de TripPanel](../tests/kaicorp_cd_rehearsal.py)

### Preparar el repositorio en GitHub

En la revisión `23ac3dc`, KaiCorp incorporó al alta las protecciones de GitHub, Renovate y el entorno de publicación. **Comprueba primero la CI en un PR a `main`**. Ejecuta `gh pr checks NUMERO --repo Ulzuhan/trippanel` y coteja estos ocho nombres con los de ese PR. Los controles se ejecutan también en cambios que solo tocan documentación. [Procedimiento de la plataforma](https://github.com/Ulzuhan/kaicorplabs-infra/blob/23ac3dcefa5938e7a4871daf5d1457ea908421ae/runbooks/onboarding-cicd.md) · [CI de TripPanel](../.github/workflows/ci.yml)

| Qué se comprueba | Controles que debe exigir GitHub Actions |
| --- | --- |
| Aplicación, permisos, restauración e interfaz | `test (ubuntu-24.04)` y `test (ubuntu-24.04-arm)` |
| Imagen de la web | `trippanel · linux/amd64` y `trippanel · linux/arm64` |
| Imagen del motor opcional | `trippanel-routing · linux/amd64` y `trippanel-routing · linux/arm64` |
| Acceso con Account | `Consentimiento y sesiones con GoTrue` |
| Índices OCI y ensayo de promoción | `merge` |

Las tres reglas de la plataforma están activas desde la primera release. La primera protege la rama principal frente a borrado y reescritura. La segunda protege los tags `v*` ya creados. La tercera exige los ocho controles de GitHub Actions sobre `main`, sin excepciones ni obligación de actualizar la rama antes de fusionar. Se incluyen los controles que ejecutan las pruebas y construyen las imágenes porque GitHub puede aceptar un control dependiente omitido. La opción de fusión automática del repositorio se configura por separado. Comprueba las reglas aplicadas con `gh api repos/Ulzuhan/trippanel/rules/branches/main` y revisa por separado el ruleset de tags.

El 3 de diciembre de 2026 GitHub devolvió `allow_auto_merge=false` y una lista vacía de entornos para TripPanel. Para completar la configuración de GitHub quedan la fusión automática y el entorno `release` restringido a `main`. El propietario confirma que la App `kaicorp-release` tiene acceso a TripPanel, registra sus identificadores públicos como variables del entorno y guarda su clave privada directamente como secreto. [Alta de releases en KaiCorp](https://github.com/Ulzuhan/kaicorplabs-infra/blob/8705c644fcddc62a639189ccc4a6964a68f2a140/runbooks/onboarding-cicd.md)

La candidata adopta la política de dependencias de KaiCorp que ya usa TabUp. Renovate propone cambios ordinarios los lunes antes de las 08:00, hora de Madrid, para versiones con al menos tres días de antigüedad. Los parches, versiones menores y actualizaciones de digest compatibles se fusionan mediante squash tras pasar los ocho controles. Las menores y parches de dependencias en 0.x requieren revisión, con las excepciones de Trivy y `golang.org/x` que aplica la plataforma. Los cambios de versión mayor y los saltos de versión menor de un lenguaje pasan por el Dependency Dashboard. Los runners de CI mantienen su versión mayor porque sus nombres forman parte de los controles obligatorios. Las alertas de seguridad pueden abrirse cualquier día. [Configuración de TripPanel](../renovate.json) · [Política aplicada en TabUp](https://github.com/Ulzuhan/tabup/blob/109a3dcd9dc71cec67175cb7f3dea5879162e2b7/renovate.json) · [Fusión automática en Renovate](https://docs.renovatebot.com/key-concepts/automerge/)

En TripPanel, fusionar una actualización en `main` ejecuta la CI. La publicación en GHCR requiere crear un tag `v*`. PixelForge ya ensaya un flujo semanal que prepara un PR de versión y emite el tag tras pasar la CI. TripPanel sigue el flujo de tag autorizado. La primera instalación privada se hizo de forma manual. [Publicador de TripPanel](../.github/workflows/docker.yml) · [Flujo semanal de PixelForge](https://github.com/Ulzuhan/pixelforge/blob/08650ac47d6278773b7b5b9c78edac48c9a8c3af/.github/workflows/release-auto.yml)

Estos comandos permiten comprobar la política desde el checkout con Node 26.13.1 y Renovate 45.12.1.

```sh
renovate-config-validator --strict --no-global renovate.json
renovate --platform=local --dry-run=extract --onboarding=false --require-config=required
```

La extracción local detectó los dos Dockerfiles, los dos workflows y las versiones de Playwright y del SDK de MCP. El ensayo termina al identificar las dependencias. La comprobación del bot en GitHub será el primer PR real de Renovate.

## Alta y primera publicación

1. **Empaquetar TripPanel.** El contenedor ejecuta TripPanel con UID 1001, raíz de solo lectura, volumen `/data` y temporales en `/tmp`. La publicación del puerto de origen se restringe a loopback. El acceso mediante el dominio de KaiCorp requiere registrar el cliente y probarlo con el proxy y el emisor del host. [Arranque en contenedor](../README.md#ejecutar-con-podman-o-docker)
2. **Registrar el servicio en infraestructura.** Generar `deploy/services/trippanel.json` con el tag y digest de la imagen instalada, el puerto asignado y la ruta del entorno privado. El generador valida la ficha junto al catálogo del mismo checkout de infraestructura. Abrir el PR de alta con la política manual. [Generador de la ficha](../scripts/kaicorp_service.py)
3. **Ensayar y desplegar con supervisión.** Probar en privado el arranque ARM64 con Podman sin root, la restauración de reservas y adjuntos y la sonda funcional con un viaje ficticio. Para la versión alojada, registrar el cliente OIDC, su callback y el grupo en Account. Probar inicio de sesión permitido y denegado, además de los permisos por viaje. Registrar arranque, copias, vigilancia y ruta pública en infra. Tras el primer despliegue supervisado, comprobar con `kaicorp-cd preview` que la ficha reproduce el contenedor. El paso a política automática requiere instalar la ficha actualizada, habilitar el servicio en el host y observar la primera promoción. [Guía de alta ARM64](https://github.com/Ulzuhan/kaicorplabs-infra/blob/cc3581c0a47bb7dd3b5c8a360907d799c0516512/runbooks/cicd.md#alta-de-un-servicio-nuevo)
4. **Anunciar en la web.** La rama local de la web incluye ficha, tarjetas, cuenta, privacidad, navegación, pie común, capturas, sitemap y `llms.txt`. Antes de fusionarla, verificar en el dominio autorizado que la demo anónima enseña datos ficticios y que «Crear un viaje» abre el formulario al volver de Account. Acordar la fecha del anuncio y distribuir el tema común a las aplicaciones en sus propias releases. [Runbook de la web](https://github.com/Ulzuhan/kaicorplabs-infra/blob/cc3581c0a47bb7dd3b5c8a360907d799c0516512/runbooks/web.md)

### Cómo publica la web de KaiCorp

La portada se entrega desde `Ulzuhan/kaicorplabs-landing`. Sus PR prueban la imagen de Nginx en AMD64 y ARM64 con las rutas y cabeceras de `tests/rules.tsv`, el escaneo de Trivy y el retorno a la release anterior. La imagen incluye las páginas, capturas y configuración de Nginx. [CI de la portada](https://github.com/Ulzuhan/kaicorplabs-landing/blob/1016d2e639f23a7d458aba7cc793f11ab75b05bb/.github/workflows/ci.yml) · [Reglas HTTP](https://github.com/Ulzuhan/kaicorplabs-landing/blob/1016d2e639f23a7d458aba7cc793f11ab75b05bb/tests/rules.tsv)

Un push a `main` publica la imagen de la rama. Un tag de versión publica el índice multiarch con su atestación y la referencia de retorno. CD v2 sigue los tags de versión de la portada. Antes de emitir el tag que anuncie TripPanel, comprueba en su dominio la demo y la creación del viaje con Account. La web de TripPanel tiene su propio tag, imagen y alta en CD. [Publicación de la portada](https://github.com/Ulzuhan/kaicorplabs-landing/blob/1016d2e639f23a7d458aba7cc793f11ab75b05bb/.github/workflows/docker.yml) · [Política de promoción](https://github.com/Ulzuhan/kaicorplabs-landing/blob/1016d2e639f23a7d458aba7cc793f11ab75b05bb/release/deploy.json)

En el ensayo histórico del repositorio anterior, el empaquetador produjo el archivo de la revisión `e84f5e5` con SHA-256 `932421b61a37a975d252466998641766900391dd3b9efb329a5af69199c1e6d8`.

### Comprobar el volumen antes de habilitar CD

La instalación privada de `v0.2.0` recuperó el billete y la captura originales del viaje ficticio de Filipinas después de reiniciar el contenedor. Al solicitar en paralelo un itinerario PDF y el OCR de una captura de 24 megapíxeles, el pico de memoria del contenedor fue de 196,3 MiB, con un límite de 384 MiB y cero swap. El motor de rutas estaba desactivado.

Para el alta en CD v2, verifica la primera copia de la plataforma y su restauración aislada. Incluye `TRIPPANEL_REQUIRE_EXISTING_DB=1` al archivo privado que recibe el contenedor por `--env-file`. Podman lee ese archivo al **crear** el contenedor. Detén el contenedor inicial y crea el definitivo con el mismo volumen, la misma imagen por digest y el archivo actualizado. Un reinicio del contenedor inicial conserva el entorno que tenía al crearse.

Antes de registrar el ID definitivo, ejecuta `podman exec "$ID" printenv TRIPPANEL_REQUIRE_EXISTING_DB` y comprueba que devuelve `1`. Recupera el viaje y abre el mismo billete desde la sesión de prueba. Conserva el ajuste para las actualizaciones y los retornos. Si se quita del archivo, `kaicorp-cd preview` detecta la diferencia con el contenedor existente. Con una copia restaurada se puede arrancar directamente en este modo.

El arranque protegido comprueba el esquema básico de TripPanel antes de aplicar las migraciones. Si falta el archivo, está vacío o pertenece a otra aplicación con un esquema distinto, el proceso termina antes de abrir el puerto. Durante el servicio, `GET /healthz` devuelve 200 con `{"status":"ok"}` cuando puede consultar el esquema y la tabla de viajes y el proceso dispone de permisos de escritura en el archivo y su directorio. Ante una pérdida del volumen o de esos permisos responde 503 con `{"status":"unavailable"}`. La sonda puede atenderse mientras SQLite guarda un billete en WAL.

La aplicación comprueba los permisos antes de abrir la base y sus diarios. Si el volumen pasa a solo lectura, una consulta de salud podría dejar un archivo `-shm` sin permiso de escritura. TripPanel evita crearlo en ese estado. En la prueba de la imagen se restablecen los permisos, se comprueba el 200 y se vuelve a guardar una aportación.

Para reproducir la pérdida y la restauración en un directorio temporal, ejecuta `python3 -m unittest discover -s tests -p test_recovery.py -v`. El ensayo recupera el mismo billete después de restaurar la copia. La comprobación completa de integridad y de referencias se ejecuta al copiar o restaurar la base. [Ensayo con volúmenes de prueba](../tests/test_recovery.py) · [Ensayo de la imagen sin privilegios](../tests/image_smoke.py)

Para ensayar el alta de la primera versión, usa una VM Linux ARM64 de laboratorio con Podman sin root y un checkout de infraestructura que admita `no_swap`. Descarga el artefacto `trippanel-oci-arm64-<run>` de la CI y extrae su `verified.tar` en un directorio nuevo. En `CI_COMMIT` indica el SHA completo de esa ejecución. Desde el checkout de TripPanel ejecuta

```sh
python3 tests/kaicorp_podman_rehearsal.py --infra "$INFRA_CHECKOUT" \
  --layout "$ARTIFACT_DIR/oci" --digest "$(cat "$ARTIFACT_DIR/digest.txt")" --revision "$CI_COMMIT"
```

El ensayo verifica las capas y la identidad de la imagen ARM64 antes de cargarla en el almacén local. Aplica los argumentos de la ficha a una red y unos volúmenes temporales. Comprueba la diferencia de entorno tras un reinicio, la equivalencia tras recrear el contenedor y la denegación del arranque con un volumen vacío. Al recuperar el volumen original, la sesión de prueba vuelve a abrir el mismo PDF. [Ensayo de alta con Podman](../tests/kaicorp_podman_rehearsal.py)

Para probar la primera imagen **publicada** en la misma VM, usa el ensayo de la rama candidata. Tras verificar la atestación del índice de `v0.1.0`, descarga el manifiesto ARM64 por ese digest. El ensayo coteja la imagen local con el índice, la revisión y el componente de la web.

```sh
BASELINE_DIGEST=sha256:a67ee577f5d233c1d9d8dc94513bbf5baba1186d6c25215cd3b6702924ea4c8d
podman pull --platform linux/arm64 "ghcr.io/ulzuhan/trippanel@$BASELINE_DIGEST"
python3 tests/kaicorp_podman_rehearsal.py --infra "$INFRA_CHECKOUT" --published \
  --digest "$BASELINE_DIGEST" --revision 03146dcf9acb36fab7586a56d91ccf34a1137fbc
```

El 3 de diciembre de 2026 se ejecutó este comando sobre la imagen publicada de la web en una VM ARM64 con Podman sin root. El kernel devolvió `402653184` en `memory.max` y `0` en `memory.swap.max`. Recrear el contenedor con el volumen original conservó el billete y los bytes del PDF. Un volumen vacío impidió el arranque y un SHA de revisión incorrecto detuvo el ensayo antes de crear contenedores. La presión de memoria con el resto de los servicios corresponde a la medición en el Mac mini.

El 3 de diciembre de 2026, en una VM de 2 GiB, la imagen ARM64 de la CI de `0d8cb64` recuperó el billete con 384 MiB de RAM y cero swap. Al detenerla, Podman agotó los diez segundos de gracia y envió SIGKILL. Se repitió el ensayo sobre esa imagen con la corrección del servidor. El contenedor terminó con código 0 dentro del plazo de seis segundos de la prueba. Al recibir SIGTERM, el servidor deja de aceptar conexiones y permite terminar las peticiones que ya ha aceptado. La prueba de regresión envía la señal durante una escritura y comprueba que el viaje queda guardado. [Imagen de partida](https://github.com/Ulzuhan/trippanel/actions/runs/47040723151) · [Prueba de escritura durante la parada](../tests/test_recovery.py)

### Reproducir la ficha de CD v2

Antes de descargar con CD v2, comprueba el espacio libre del volumen de la caché. La web ARM64 de `v0.2.0` suma 261.592.578 bytes comprimidos, incluida su configuración. Con la caché vacía, CD v2 exige 2.120.112.136 bytes libres para descargarla y cargarla en Podman. Al preparar el corte comprueba además el tamaño del volumen de datos que va a copiar. [Descargador de KaiCorp](https://github.com/Ulzuhan/kaicorplabs-infra/blob/fc09bbe928292eb671fa1b932d909ec6ad5b1377/deploy/cd/descarga.py#L344)

Usa un checkout de confianza de infraestructura. El ejemplo se ejecuta desde TripPanel. `BASELINE_DIGEST` contiene el digest completo del índice OCI publicado y verificado para la release ya instalada. `PRIVATE_ENV_PATH` contiene la ruta absoluta del archivo del host con las variables de Account y del relay. Guarda la salida en un directorio de trabajo distinto de `deploy/services` y comprueba el código de salida antes de incorporar la ficha al PR.

```sh
python3 scripts/kaicorp_service.py --infra "$INFRA_CHECKOUT" \
  --tag "$BASELINE_TAG" --digest "$BASELINE_DIGEST" \
  --port "$LOOPBACK_PORT" --env-file "$PRIVATE_ENV_PATH" --no-swap > "$DRAFT_DIR/trippanel.json"
python3 tests/kaicorp_cd_rehearsal.py --infra "$INFRA_CHECKOUT" --no-swap
```

Si ejecutas el generador de `v0.1.0`, conserva `--no-swap` en ambos comandos.
El generador de `v0.2.0` incluye siempre `container.no_swap: true` y acepta
la orden anterior. Con el esquema antiguo de infraestructura (`c1ffe90`) sale
con error antes de emitir la ficha. Desde la revisión `8705c64`, el reconciliador de infraestructura aplica `--memory 384m` y
`--memory-swap 384m` en cada relevo. En una VM ARM64 con Podman sin root,
la primera opción por sí sola permitía otros 384 MiB de swap. Con las dos
opciones el kernel fijó la swap a cero. En cada instalación, comprueba
dentro del contenedor que `/sys/fs/cgroup/memory.max` devuelve `402653184`
y `/sys/fs/cgroup/memory.swap.max` devuelve `0`.

El ensayo usa el motor de CD v2 y el simulador de Podman de infraestructura. Comprueba que el primer ciclo queda en manual, el corte supervisado copia el volumen, la nueva imagen queda activa y el retorno recupera el contenedor y el pin anteriores. También comprueba el rechazo de un puerto ocupado en el catálogo. Las referencias de imagen y el puerto del ensayo pertenecen al entorno de prueba. Para el alta, genera la ficha con el digest instalado y el puerto real del servicio. Verifica el volumen persistente, el acceso al relay y la ruta propuesta `trippanel.kaicorplabs.com`. Contrasta la ficha con el contenedor mediante `kaicorp-cd preview`. [Ensayo del motor](../tests/kaicorp_cd_rehearsal.py) · [Esquema del reconciliador](https://github.com/Ulzuhan/kaicorplabs-infra/blob/8705c644fcddc62a639189ccc4a6964a68f2a140/deploy/cd/ficha.py)

#### Ensayo de las actualizaciones automáticas

El mismo comando ensaya la política posterior al alta con el reconciliador de la revisión `8705c64`. Tras un corte supervisado, la simulación habilita el automático para TripPanel. Si la CI probó la vuelta atrás contra otra imagen o la release declara una migración manual, la vista previa pide intervención y conserva el contenedor activo. Para un parche compatible se comprueban la copia del volumen, el límite de memoria sin swap, el pin que usará el lanzador y que solo la candidata puede escribir en los datos.

En el parche siguiente, la sonda local responde 200 y la pública devuelve 503. El reconciliador recupera el contenedor anterior y su pin, marca el tag fallido y bloquea el siguiente intento. Este ensayo utiliza un checkout privado de infraestructura y referencias de laboratorio. La CI pública de TripPanel prueba las imágenes y la conservación de los datos al cambiar de versión. [Ensayo con el reconciliador](../tests/kaicorp_cd_rehearsal.py) · [Ensayo sobre datos actuales](../tests/multileg_rollback.py)

### Probar las dos entradas desde la web

Construye la revisión de `kaicorplabs-landing` que incluye la ficha. Desde ese repositorio, este ejemplo de laboratorio prueba las reglas HTTP de la imagen y abre después un origen para el recorrido de Account.

```sh
set -eu
docker build -t landing-trippanel:ensayo .
imagen=$(docker image inspect --format '{{.Id}}' landing-trippanel:ensayo)
bash scripts/image-test.sh "$imagen" tests/rules.tsv "$PWD"
id=$(docker run -d --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
  --memory 128m --pids-limit 64 -p 127.0.0.1::8080 "$imagen")
direccion=$(docker port "$id" 8080/tcp)
LANDING_PORT=${direccion##*:}
```

Desde TripPanel, pasa `--landing-port "$LANDING_PORT"` al [ensayo HTTPS con el portal de Account](#ensayo-https-con-el-portal-de-account). El navegador entra desde la ficha de la imagen, abre el viaje de muestra y crea uno privado con una cuenta autorizada. Al terminar, retira el contenedor de laboratorio con `docker rm -f "$id"` en la misma sesión.

El 3 de diciembre de 2026, Nginx ARM64 sirvió la ficha desde el paquete de 93 archivos de la web `b7aee2e`, con las cabeceras de esa revisión. Una viajera pidió su primera herramienta desde **Create a trip**. Mientras esperaba, pudo abrir la demo. Tras la aprobación desde `/admin`, volvió al catálogo con la misma sesión de Account, concedió el consentimiento y creó su primer viaje. Al perder la cookie de TripPanel, pudo volver desde la ficha y recuperar ese viaje. Con el permiso retirado, un nuevo acceso quedó denegado y la demo siguió disponible. [Recorrido de aceptación](../tests/account_portal_browser.cjs)

El 4 de diciembre se repitió el recorrido con la imagen ARM64 de la [ficha en la portada vigente](https://github.com/Ulzuhan/kaicorplabs-landing/pull/4). Pasaron las 85 reglas HTTP de esa imagen. Desde la ficha servida por Nginx, el navegador abrió la demo y completó con Account la solicitud, la aprobación de la primera herramienta y la creación de un viaje. La prueba usó cuentas y claves temporales. En la ventana de alta se comprobará el mismo recorrido a través del dominio público.

Las dos capturas del catálogo proceden del viaje ficticio en `/demo?paso=3`. Las reglas de la imagen comprueban los bytes que sirve Nginx para los dos tamaños.

El 2 de diciembre de 2026 se verificó la rama local de la web `trippanel-ficha`, commits `28fe742` y `e84f5e5`, sobre una copia de `main` en `6851cc2`. Lighthouse 12.8.2 móvil auditó las trece páginas servidas en loopback con respuesta de Account simulada para visitantes. La ficha obtuvo 97 en rendimiento y 100 en accesibilidad, buenas prácticas y SEO. En el conjunto, el rendimiento quedó entre 91 y 98 y las otras tres categorías obtuvieron 100 en cada página. El comprobador de maquetación recorrió once anchuras entre 320 y 1920 px en portada, catálogo, ficha, cuenta y privacidad, sin desplazamiento horizontal. Se verificaron también los recursos enlazados, las dos tallas de imagen y las trece entradas del sitemap. La distribución del tema a las demás aplicaciones y la medición a través del dominio público corresponden al lanzamiento.

En la revisión local `b5e9004` de la web, el recorrido móvil desde la ficha abrió la demo, descargó el billete ficticio y llegó al formulario de creación con una cuenta de ensayo. La página de privacidad que explica los cambios de horario sin conexión obtuvo 96 en rendimiento y 100 en accesibilidad, buenas prácticas y SEO en Lighthouse móvil.

## Identidad y demo pública

El grupo de Account da acceso a la aplicación. Cada invitación concede un rol en un solo viaje cuando su destinatario la canjea. TripPanel identifica al viajero por el emisor y el identificador estable `sub`. Cambiar el correo o cerrar la sesión del navegador conserva sus viajes. Los viajes creados en modo local pertenecen al perfil local original. Al habilitar Account sobre una base con datos locales, el operador debe acordar su traslado con los titulares antes del cambio.

| Variable | Valor o procedencia |
| --- | --- |
| `TRIPPANEL_AUTH_MODE` | `account` para la instalación alojada |
| `TRIPPANEL_OIDC_ISSUER` | `https://id.kaicorplabs.com/auth/v1` |
| `TRIPPANEL_OIDC_INTERNAL_BASE` | Origen del gateway accesible desde el contenedor. Si se omite, usa el origen del emisor |
| `TRIPPANEL_OIDC_CLIENT_ID`, `TRIPPANEL_OIDC_CLIENT_SECRET` | Cliente confidencial específico de TripPanel. Inyectar desde el almacén de secretos |
| `TRIPPANEL_OIDC_REDIRECT_URI` | URL HTTPS exacta del subdominio acordado, con la ruta `/api/auth/callback` |
| `TRIPPANEL_OIDC_REQUIRED_GROUP` | Nombre exacto del grupo autorizado. El grupo elegido para el alta en KaiCorp es `trippanel` |
| `TRIPPANEL_SESSION_TTL_HOURS` | Máximo local, de 1 a 24 horas. El valor por defecto es 2 |
| `TRIPPANEL_ACCOUNT_URL` | Enlace opcional para «Mi cuenta». Si apunta a `account.kaicorplabs.com`, activa además el selector de aplicaciones y los enlaces del pie de KaiCorp Labs |
| `TRIPPANEL_MCP_CLIENTS` | Opcional. Objeto JSON de clientes públicos de asistentes y sus retornos exactos en el fichero de entorno del contenedor web. Sin clientes, OAuth para MCP está desactivado. [Alta y comprobación](oauth-mcp.md) |

El alta de identidad en el Mac mini requiere aprobación manual. El operador registra el cliente de TripPanel, vincula el grupo y añade `TRIPPANEL_OIDC_REQUIRED_GROUP` al entorno del servicio y del agente de correo. El proxy conserva el `Host` público en las peticiones al origen. La sonda privada usa `/healthz` en loopback. La configuración incompleta impide el arranque. [Procedimiento de identidad para CD en el Mac mini](https://github.com/Ulzuhan/kaicorplabs-infra/blob/23ac3dcefa5938e7a4871daf5d1457ea908421ae/runbooks/cd-identidad.md)

Para el alta en KaiCorp se ha elegido que TripPanel se pueda solicitar desde Account. Un administrador aprueba la primera herramienta de cada persona. Si esa persona ya tiene otra herramienta concedida, Account concede TripPanel al solicitarlo. La cuenta empieza con su propia lista de viajes y necesita una invitación de cada viaje ajeno. [Política de acceso de KaiCorp](https://github.com/Ulzuhan/kaicorplabs-infra/blob/23ac3dcefa5938e7a4871daf5d1457ea908421ae/estado/identidad.md)

El cliente descubre los endpoints, solicita el alcance `openid` y canjea el código con PKCE S256 y `client_secret_post`. Comprueba la firma del ID token, su nonce y su audiencia. Verifica en el token de acceso ES256 el emisor, la audiencia `authenticated`, el cliente y el grupo. UserInfo debe confirmar el mismo sujeto. TripPanel conserva un identificador opaco por navegador en una cookie HTTPS. La sesión caduca al primero de los vencimientos de los tokens y el máximo local. [Implementación de GoTrue fijada por KaiCorp](https://github.com/supabase/auth/tree/4eee58f296d9698a1c2c0ae14d7a0b379c7622d3/internal/api/oauthserver)

**Cerrar sesión** invalida el acceso desde ese navegador. Si el emisor envía un cierre firmado, `POST /api/auth/backchannel` admite cierres por sesión o por sujeto. GoTrue v2.197.0 no anuncia ese canal en discovery. En este despliegue hay que contar con la expiración de los tokens para aplicar una baja de grupo a una sesión ya abierta. MCP exige una sesión de Account vigente del titular además de su credencial de viaje. El agente de correo aplaza la entrega si el titular carece de sesión vigente. La demo pública en `/demo` se construye con el viaje ficticio y un PDF incluido en la imagen. Los enlaces privados compartidos y sus feeds mantienen su mecanismo de revocación por viaje.

El job de CI `Consentimiento y sesiones con GoTrue` compila la revisión de KaiCorp, inicia PostgreSQL y GoTrue en un entorno temporal y registra un cliente con un secreto efímero. Comprueba consentimiento, creación permitida, rechazo por grupo y cierre de sesión. Para repetirlo como usuario sin privilegios instala PostgreSQL con `initdb`, `pg_ctl` y `psql` en el PATH, Go compatible con el `go.mod` del emisor y PyJWT con soporte criptográfico. Desde la raíz de TripPanel puedes reproducirlo con estos comandos.

```sh
lab=$(mktemp -d)
git clone --depth 1 --branch v2.197.0 https://github.com/supabase/auth.git "$lab/auth"
test "$(git -C "$lab/auth" rev-parse HEAD)" = 4eee58f296d9698a1c2c0ae14d7a0b379c7622d3
(cd "$lab/auth" && go build -trimpath -o "$lab/gotrue" .)
PYTHONPATH=. python3 tests/gotrue_smoke.py --auth-bin "$lab/gotrue"
```

El commit esperado es `4eee58f296d9698a1c2c0ae14d7a0b379c7622d3`. El ensayo usa un grupo de prueba en PostgreSQL. El dominio público, el túnel y los grupos de producción se verifican en el alta supervisada. Antes de autorizar el retorno de una versión alojada, verificar que la imagen anterior aplica las mismas comprobaciones de acceso sobre los datos actuales. [Ensayo de GoTrue](../tests/gotrue_smoke.py) · [Pruebas de sesiones y permisos](../tests/test_account.py)

### Ensayo HTTPS con el portal de Account

TripPanel puede usar el emisor HTTPS público para completar el acceso. Si el contenedor resuelve el dominio del emisor y confía en su certificado, omite `TRIPPANEL_OIDC_INTERNAL_BASE`. En el ensayo, Chromium entra por el portal y el servidor de TripPanel usa la pasarela pública del entorno de prueba para consultar los metadatos y las claves, canjear el código y confirmar el sujeto en UserInfo. Account usa su propia conexión al emisor. La prueba comprueba que las cuatro peticiones de TripPanel llegan a la pasarela prevista. [Ensayo reproducible](../tests/account_portal.py)

El job de identidad usa Chromium en un runner ARM64. Arranca la imagen de TripPanel que la CI construyó y escaneó para ese commit. Comprueba el ID de configuración antes de iniciar el contenedor con límite de 384 MiB, raíz de solo lectura y swap desactivada. El navegador entra por tres nombres de laboratorio que terminan en el mismo proxy HTTPS en loopback. TripPanel y el portal se comunican con el emisor a través de un listener privado. Las contraseñas, claves TLS, clientes OAuth y bases de este ensayo se generan para esa ejecución. [Workflow](../.github/workflows/ci.yml) · [Ensayo de integración](../tests/account_portal.py)

La revisión de Account es `318e2fa`. Su política de formularios admite los subdominios HTTPS de la misma organización. Para que Chromium complete la redirección después del consentimiento, la dirección pública de TripPanel debe usar el puerto HTTPS estándar. El puerto de origen del contenedor puede ser distinto. El ensayo conserva ambos puertos independientes. El ensayo registra el grupo de prueba y usa las órdenes de Account `vincular`, `aprobar` y `revocar`. Prueba la creación después del acceso, el rechazo de una cuenta sin grupo y el canje de la invitación por una lectora. Desde otro navegador, el propietario entra en Account y pulsa **Open** en TripPanel. El enlace `/?sso=1` inicia el acceso y abre su viaje con el consentimiento que ya concedió. La orden de baja de Account impide un nuevo acceso al antiguo miembro que ya había consentido. [Portal de Account](https://github.com/Ulzuhan/kaicorp-account/tree/318e2fa3a75d6874ae9a7d1e4152c59b5a6b427c) · [Política de formularios](https://github.com/Ulzuhan/kaicorp-account/blob/318e2fa3a75d6874ae9a7d1e4152c59b5a6b427c/internal/httpapi/server.go#L193)

El ensayo configura TripPanel como herramienta solicitable. Una viajera abre una invitación y pide acceso. Mientras espera, Account muestra la solicitud pendiente y TripPanel sigue sin emitirle sesión. Un administrador de prueba revisa la solicitud en `/admin`. Después de la aprobación, «Crear un viaje» abre el formulario en un navegador nuevo y la lista de viajes de la viajera sigue vacía. Otra viajera, que ya tiene una herramienta concedida, pide TripPanel desde su invitación, acepta el consentimiento y entra en ese viaje con permiso de lectura. [Recorrido de Chromium](../tests/account_portal_browser.cjs)

Para repetir el recorrido con el servidor local, prepara GoTrue como en el ejemplo anterior, instala Nginx y las herramientas NSS en Linux, y ejecuta lo siguiente. Chromium usa un perfil desechable con la CA del laboratorio en Linux. En macOS, el proceso de Chromium acepta la clave pública del certificado efímero. En ambos sistemas, TripPanel y Account verifican el certificado del gateway.

```sh
git clone https://github.com/Ulzuhan/kaicorp-account.git "$lab/account-src"
git -C "$lab/account-src" checkout --detach 318e2fa3a75d6874ae9a7d1e4152c59b5a6b427c
(cd "$lab/account-src" && go build -trimpath -o "$lab/account" ./cmd/account)
npm install --prefix "$lab/browser" --ignore-scripts --no-audit --no-fund playwright@1.63.0
"$lab/browser/node_modules/.bin/playwright" install chromium
NODE_PATH="$lab/browser/node_modules" PYTHONPATH=. python3 tests/account_portal.py \
  --auth-bin "$lab/gotrue" --account-bin "$lab/account" --account-source "$lab/account-src"
```

## Evidencia de recuperación local

Para recuperar la base de un paquete de infraestructura, ejecuta `recovery.py restore` de la versión que vas a arrancar sobre la copia extraída, con un destino nuevo. Antes de reabrir el servicio, revisa las altas, bajas y cambios de rol posteriores a la copia. El ensayo de Account consume una invitación y revoca un enlace público, una clave MCP, una dirección de correo y una regla de aprobación después de la copia. Tras restaurarla y volver a entrar con Account, comprueba que los accesos anteriores siguen inactivos y que el calendario conserva su contenido al emitir un enlace nuevo. [Ensayo con Account](../tests/test_account.py)

`python3 -m unittest discover -s tests -p test_recovery.py -v` abre una instalación ficticia en WAL, confirma el cambio de las 13:00 y toma la copia mientras la conexión escritora sigue abierta. Tras la copia registra otro mensaje en la base original. La instancia restaurada recupera el instante exacto de la copia, el mismo calendario, el aviso del viajero y un billete idéntico byte a byte. El usuario de lectura sigue sin poder descargarlo. El ensayo termina registrando un mensaje nuevo en la base recuperada y comprueba por separado el rechazo de una copia dañada y de un destino ocupado.

La copia diaria al USB de KaiCorp conserva los 14 paquetes más recientes. La revisión `8705c64` de infraestructura incorpora la base de TripPanel mediante la API de copia de SQLite y comprueba su integridad. Antes de dar por cubierta la copia diaria, comprueba la versión efectiva del creador en el host, acuerda quién puede restaurar los datos y recupera una generación que contenga TripPanel en un directorio aislado. La comprobación del viaje restaurado incluye el horario vigente, el billete y los permisos. [Procedimiento de recuperación de TripPanel](https://github.com/Ulzuhan/kaicorplabs-infra/blob/8705c644fcddc62a639189ccc4a6964a68f2a140/runbooks/onboarding/trippanel.md#copia-y-recuperación)

Para cumplir el control de un único escritor durante el corte, la entrega de correo local también debe quedar en pausa y el MTA debe conservar su cola. Las pruebas locales cubren la restauración y el retorno entre dos imágenes por digest. Para el alta quedan las sondas del dominio público y el ensayo con las releases y la configuración del host. [Comandos de copia y restauración](../README.md#copiar-y-recuperar-una-instalación)

## Ensayo y política de release

El 3 de diciembre de 2026 se ensayó el paso de la imagen publicada de `v0.2.0` a la candidata `e7487a7` y la vuelta a la imagen original sobre el mismo volumen. Alex recuperó el PDF y las referencias privadas de dos vuelos, uno creado en cada versión. El calendario compartido conservó su contenido tras el retorno y omitió ambas referencias. En la VM ARM64 de 2 GiB, la prueba de documentos alcanzó un pico acumulado de 324,7 MiB con un límite de 384 MiB, cero swap y cero procesos terminados por falta de memoria. [Ensayo de la imagen](../tests/image_smoke.py) · [Publicación de v0.2.0](https://github.com/Ulzuhan/trippanel/actions/runs/47111190466)

La primera release declara promoción manual. La suite de contenedor crea un viaje en un volumen temporal, inicia dos sesiones, ensaya la extracción de un PDF y aprueba una reprogramación. Tras reemplazar el contenedor exige el mismo evento ICS, el mismo billete byte a byte, una sola revisión y la denegación de descarga al lector. También comprueba la copia y la restauración dentro del runtime. [Prueba ejecutable](../tests/image_smoke.py) · [Política inicial](../release/deploy.json)

Cuando existe una publicación anterior válida, `release/rollback-image` debe contener su referencia completa por digest. El control del tag recorre las versiones menores que la candidata en orden semántico descendente. Salta las que solo tienen ejecuciones terminadas sin éxito y detiene la publicación si alguna más reciente sigue pendiente. Para la última publicada con éxito, comprueba el digest en GHCR y la atestación de su workflow, tag y commit. Si todos los intentos anteriores fallaron, aplica la política de primera instalación manual y se ensaya el reinicio de la propia candidata sobre el volumen. El control exige además que [`VERSION`](../VERSION) nombre la versión del tag; lo que trae cada versión está en el [registro de cambios](../CHANGELOG.md). [Control de la release](../scripts/release_gate.py)

Para comprobar un escaneo local con Podman, guarda la candidata con `podman save --format oci-archive`, extrae el archivo en un directorio y ejecuta `trivy image --input DIRECTORIO --scanners vuln --ignore-unfixed --severity HIGH,CRITICAL --exit-code 1`. Las sondas del host deben consultar `/healthz` explícitamente. Podman omite la instrucción HEALTHCHECK del Dockerfile cuando exporta en formato OCI.

El repositorio público ejecuta la CI en cada push a `main` y en las pull requests. Las pruebas de la aplicación se ejecutan en runners AMD64 y ARM64 de GitHub. El workflow de publicación requiere un tag de versión autorizado. La primera admisión en CD v2 se realiza después de verificar la release y configurar el servicio en el host. [CI pública de TripPanel](https://github.com/Ulzuhan/trippanel/actions/workflows/ci.yml) · [Workflow de publicación](../.github/workflows/docker.yml)

### Release automática

Una release de parche puede salir sin nadie delante cuando solo trae actualizaciones de dependencias. La prepara la App `kaicorp-release` con [`release-auto.yml`](../.github/workflows/release-auto.yml); las reglas están en [`scripts/release_auto.py`](../scripts/release_auto.py).

Hay release solo si se cumple todo esto desde el último tag:

- Cada PR mezclado en `main` lo abrió y lo mezcló `renovate[bot]`, tras la CI obligatoria, o solo toca ficheros que no llegan a la imagen: documentación, `renovate.json` y la propia release automática.
- Alguno cambia la imagen. Si solo cambian los workflows, la imagen sería la misma y no hay release.
- Ningún automerge toca `release/` ni los ficheros de persistencia (`store.py`, `migration.py`, `recovery.py`).
- `release/deploy.json` dice `auto`, la CI de `main` está en verde y el último tag se publicó.

Cualquier otro PR cuenta como humano, también uno de Renovate mezclado a mano. Con trabajo humano sin publicar no hay release automática: la decide quien entrega, con su tag.

| Paso | Qué ocurre |
| --- | --- |
| Preparar | La App abre «Preparar vX.Y.Z» con auto-merge. Solo cambia `VERSION`, `CHANGELOG.md` y `release/rollback-image`, que pasa a nombrar por digest la imagen del último tag. |
| CI del PR | Ensaya la vuelta atrás contra esa imagen, como en cualquier entrega. |
| Tag | Cuando la CI de `main` pasa sobre ese commit, `check-tag` repite las reglas y la App empuja el tag `vX.Y.Z`. |
| Publicación | El tag pasa el [control de la release](../scripts/release_gate.py) y `docker.yml` publica, igual que con un tag puesto a mano. |

Para parar una release, basta cerrar su PR. Una ejecución a mano del workflow es un ensayo salvo que se desmarque: decide y prueba el token de la App sin abrir nada. El workflow no tiene horario todavía; se añade cuando ese ensayo pase.

La App necesita el entorno `release`, limitado a `main`, con la variable `KAICORP_RELEASE_CLIENT_ID` y el secreto `KAICORP_RELEASE_PRIVATE_KEY`; además, la etiqueta `release-automatica` y el auto-merge del repositorio. [Pruebas de las reglas](../tests/test_release_auto.py)

### Retorno a la imagen publicada de v0.1.0

Con las imágenes de GHCR de `v0.1.0` y `v0.2.0`, la VM ARM64 de 2 GiB conservó la salida de las 13:00, el billete privado, el calendario y el aviso después de volver a la primera versión. También se recuperó el billete desde una copia independiente. En la candidata, el OCR de 24 megapíxeles junto a un PDF alcanzó 240,1 MiB y la descarga de doce billetes en ZIP alcanzó 51,7 MiB, con un límite de 384 MiB, cero swap y cero procesos terminados por falta de memoria. Las medidas corresponden a la aplicación. [Prueba de la release](https://github.com/Ulzuhan/trippanel/blob/v0.2.0/tests/image_smoke.py)

En una VM ARM64 de 2 GiB se creó un viaje con la imagen de GHCR de `v0.1.0` y se aprobó el cambio de vuelo a las 13:00 en la candidata `ce99a31`. Al volver a la imagen publicada sobre el mismo volumen se conservaron el horario, los bytes del billete, el calendario y un único aviso. El lector siguió sin poder descargar el billete. Tras arrancar de nuevo la candidata, el ensayo con OCR de 24 megapíxeles y PDF registró un pico de 331,8 MiB para el contenedor, con límite de 384 MiB, cero swap y cero procesos terminados por falta de memoria. La capacidad junto con los demás servicios del Mac mini queda por medir. [Ensayo del contenedor](../tests/image_smoke.py)

La candidata integrada `ee07ed8` se construyó con el Dockerfile del repositorio en esa VM. Alex importó un aviso de asiento con un PDF privado. Al volver a `v0.1.0`, Alex pudo abrirlo y Sam recibió 404. Al reactivar la candidata, Sam pudo descargar su billete de vuelo desde la carpeta ZIP. El ensayo arrancó también una base restaurada en otro archivo. Recuperó ambos documentos con sus permisos y comprobó que el enlace de calendario anterior a la restauración devolvía 404. El contenedor alcanzó **51,7 MiB** al exportar doce billetes y **324,5 MiB** durante la carga de OCR y PDF. Las dos cargas terminaron con cero procesos terminados por falta de memoria. [Prueba de retorno y restauración](../tests/image_smoke.py)

Trivy 0.76.2 analizó esa misma imagen ARM64 con la base de vulnerabilidades del 3 de diciembre de 2026 a las 07:07 UTC. El ID de imagen fue `sha256:d0cf91edcf514244c269abbc21eb1627c492acc30942e6490284e6583610bf35`. El escaneo de los paquetes Debian encontró cero vulnerabilidades altas o críticas con corrección disponible, que es el umbral de la CI.

La candidata `3b308cb` reúne la corrección de la fecha local de los vuelos y el perfil sin swap. En la VM ARM64 se ensayó su imagen `sha256:7a85d5ec1f98aff0f428b680113c963372bc6312208fec1043ada9fba6775e85` con la base publicada de `v0.1.0`. La vuelta y la restauración independiente conservaron el aviso personal y el billete con sus permisos. El pico del contenedor fue de 324,8 MiB con OCR de 24 megapíxeles y PDF, y de 51,9 MiB al descargar doce billetes en ZIP. El límite fue de 384 MiB, con cero swap y cero procesos terminados por falta de memoria. Trivy 0.76.2 analizó los paquetes Debian 13.8 de esta imagen con la misma base del 3 de diciembre y registró cero hallazgos altos o críticos con corrección disponible. [Ensayo reproducible](../tests/image_smoke.py)

El 3 de diciembre de 2026 se repitió el ensayo en AMD64 emulado con la candidata `007ec5c` (ID local `sha256:4c48992cd8b0f59da6da7cf59202ef2c46e63ca660f2269f64480c56d370c24d`) y el manifiesto AMD64 de la misma release. El retorno sobre el volumen original y la restauración independiente conservaron la alerta, el billete y sus permisos. La secuencia de OCR y PDF alcanzó **382,6 MiB de 384 MiB** y la descarga de doce billetes en ZIP alcanzó **94,1 MiB**. La swap estaba desactivada y el ensayo terminó con cero procesos terminados por falta de memoria. El margen de 1,4 MiB bajo emulación corresponde a esa carga. La capacidad del Mac mini se comprobará en ARM64 junto con sus servicios habituales. [Ensayo de retorno](../tests/image_smoke.py)

Para repetir el recorrido desde el checkout de la candidata `007ec5c`, selecciona la arquitectura y usa el manifiesto de esa arquitectura como base de retorno. Así también puedes ensayar AMD64 en una máquina ARM64 que disponga de emulación.

```sh
arquitectura=arm64  # usa amd64 para repetir el segundo ensayo
indice=$(cat release/rollback-image)
base=${indice%@*}
case "$arquitectura" in
  arm64) manifiesto=sha256:0e5dbbd65ca473945a4dcfae3190ca5c74af19ec30a8fe6eaf52358ab9e585bb ;;
  amd64) manifiesto=sha256:5c80899c8b95e973bec7ee770f26badec3a1e8c20a24c2aeabd65f9496fce068 ;;
esac
anterior="$base@$manifiesto"
candidata="localhost/trippanel:ensayo-retorno-$arquitectura"
podman pull --platform "linux/$arquitectura" "$anterior"
podman build --platform "linux/$arquitectura" --label "io.kaicorp.trippanel.rollback-image=$indice" \
  -t "$candidata" .
python3 tests/image_smoke.py --engine podman --arch "$arquitectura" \
  --candidate "$candidata" --previous "$anterior"
```

### Captura por texto y enlace

En el ensayo local de la entrega `47239be`, la candidata recibió una confirmación de hotel y guardó una segunda aportación pendiente. Al volver a la imagen anterior con el mismo volumen, el titular recuperó la estancia. Al reactivar la candidata, se recuperaron el texto y el enlace privados, el borrador y el resultado de repetir la aportación. El lector ajeno a la estancia recibió HTTP 404 al solicitar la fuente. La prueba corrió en ARM64 y AMD64 emulado con el límite habitual de 384 MiB. La restauración independiente de SQLite también conservó la evidencia y los permisos. [Ensayo de imagen](../tests/image_smoke.py) · [Restauración](../tests/test_recovery.py)

### Retorno con trenes, restaurantes, actividades y coches de alquiler

El ensayo usa dos procesos de servidor y la misma base SQLite. La candidata crea un viaje con un billete ferroviario y la revisión `3833877`, anterior al soporte para trenes, lo abre como traslado con las estaciones y la hora. Desde esa revisión se descarga el mismo PDF y se aprueba un cambio de salida. Al arrancar de nuevo la candidata se recuperan el tipo Tren, el número de servicio, el andén, el asiento privado y la nueva hora. El evento de calendario conserva su UID durante el recorrido. Para repetirlo, extrae el commit anterior con `git archive` y pasa su directorio a `python3 tests/train_rollback.py --previous DIRECTORIO`. [Ensayo de retorno](../tests/train_rollback.py) · [Verificación por arquitectura](../.github/workflows/ci.yml)

El ensayo anterior también crea un restaurante y una actividad nocturna con billete. Durante el retorno, la versión antigua los abre como traslados, permite descargar el original y aprobar un cambio de inicio. Al recuperar la candidata se comprueban las categorías, las plazas, la dirección privada, la nueva hora y la identidad de ambos eventos en el calendario. Estas categorías se guardan en la base de TripPanel y usan el proceso web y el relay existentes. [Comprobaciones reproducibles](../tests/train_rollback.py)

La reserva de coche utiliza la misma base y el mismo proceso de avisos de TripPanel. El ensayo de retorno crea un alquiler de varios días, descarga su bono con la revisión `3833877` y cambia la hora de recogida desde esa revisión, que lo presenta como traslado entre las dos oficinas. Al recuperar la candidata se comprueban el tipo de reserva, la recogida modificada, la devolución, las instrucciones privadas y el bono. [Ensayo con la revisión anterior](../tests/train_rollback.py) · [Ensayo en las imágenes](../tests/image_smoke.py)

La prueba de recuperación toma una copia con el diario WAL activo y restaura la base en otro directorio. Comprueba que se recuperan ambas oficinas, el horario de devolución y los mismos bytes del bono. Alex conserva las instrucciones privadas y Noa recibe una denegación al solicitar el documento. [Ensayo de restauración](../tests/test_recovery.py)

Las imágenes de `862df9c` pasaron el recorrido del alquiler con el límite de 384 MiB de la ficha. En la prueba de OCR de 24 megapíxeles e impresión simultánea del itinerario, el contenedor alcanzó 238,1 MiB en el runner ARM64 y 237,8 MiB en AMD64. Ambos terminaron con cero procesos finalizados por falta de memoria. [Medición ARM64](https://github.com/Ulzuhan/trippanel/actions/runs/46951949961/job/143716868252) · [Medición AMD64](https://github.com/Ulzuhan/trippanel/actions/runs/46951949961/job/143716868113)

### Duplicación de viajes y plantillas

En una reserva multitrayecto, SQLite guarda el PDF una vez. Para ensayar el retorno, la CI vuelve a `b4376d5` sobre el mismo volumen. Esa revisión muestra los tramos como reservas individuales y permite descargar el billete desde el primero a sus viajeros autorizados. Tras aprobar un cambio en el segundo y reactivar la candidata, el viajero de ese tramo recupera el PDF y el horario corregido. El ensayo repite la comprobación contra una restauración independiente. La prueba de imagen exporta doce tramos con un solo PDF de más de 2 MiB y registra el pico del contenedor en ARM64 y AMD64 con el límite de 384 MiB. [Retorno y restauración](../tests/multileg_rollback.py) · [Ensayo de memoria](../tests/image_smoke.py)

En el runner ARM64 de la revisión `4b03541`, la exportación de los doce tramos con un PDF de 2.099.229 bytes produjo un HTML de 2.801.779 bytes. El pico de memoria del contenedor fue de **35,2 MiB**. El ensayo concurrente de OCR de 24 megapíxeles y generación de PDF alcanzó **238,2 MiB**. Ambas pruebas terminaron sin procesos cancelados por falta de memoria. [Mediciones del runner ARM64](https://github.com/Ulzuhan/trippanel/actions/runs/46958768869/job/143741813505)

La CI crea una copia de un itinerario, confirma un ferry y aplica una plantilla de equipaje. Con la revisión `3a49b67`, anterior a estas funciones, abre el mismo viaje y marca el equipaje como preparado. Al reactivar la candidata, comprueba el ferry confirmado, los tramos pendientes y la marca de equipaje. Repite las comprobaciones tras restaurar SQLite en un directorio nuevo. Para reproducirlo, extrae esa revisión con `git archive` y ejecuta `python3 tests/trip_copy_rollback.py --previous DIRECTORIO`. [Ensayo con ambas revisiones](../tests/trip_copy_rollback.py)

La prueba de imagen duplica doce reservas que llevan un PDF de más de 2 MiB cada una. Arranca un contenedor nuevo con el límite de 384 MiB y la swap desactivada. En la revisión `d3c953b`, los doce documentos ocupaban 25.190.895 bytes en origen y la copia generó doce tramos pendientes con cero bytes de adjuntos. El pico del cgroup fue de 24.813.568 bytes en ARM64 y 24.834.048 bytes en AMD64, unos 23,7 MiB en ambos casos, con cero procesos terminados por falta de memoria. Estas medidas corresponden a la aplicación en los runners nativos de GitHub. [Ensayo de imagen](../tests/image_smoke.py) · [Registro ARM64](https://github.com/Ulzuhan/trippanel/actions/runs/46928768410/job/143632399879) · [Registro AMD64](https://github.com/Ulzuhan/trippanel/actions/runs/46928768410/job/143632399959)

### Notas y copias sin conexión

En ARM64, la revisión `90b1d2f` alcanzó **24,3 MiB** al exportar 128 ideas personales de un viaje con 256 ideas y aplicar una edición. El ensayo de horarios mide por separado la exportación de doce reservas con billetes de más de 2 MiB en origen. Selecciona solo los horarios, importa un cambio de entrada de alojamiento y repite la importación en un contenedor con 384 MiB y la swap desactivada. El ensayo de retorno comprueba que la versión anterior puede aprobar la propuesta y que tanto la candidata reactivada como la copia restaurada reconocen esa aprobación. [Medición de ideas en ARM64](https://github.com/Ulzuhan/trippanel/actions/runs/46962482109/job/143755846316) · [Ensayo de horarios](../tests/image_smoke.py) · [Retorno y restauración](../tests/multileg_rollback.py)

La copia HTML recorre las ideas seleccionadas de SQLite de una en una. Cada cambio descargado corresponde a una idea y se concilia con su versión vigente. La CI prepara 256 ideas, exporta las 128 personales sin coordenadas y mide la revisión y aplicación de un cambio en un contenedor de 384 MiB con swap desactivada. El ensayo de retorno comprueba que una revisión anterior puede editar la idea y que, al reactivar la candidata o restaurar la copia, esa edición aparece en la comparación. [Prueba de imagen](../tests/image_smoke.py) · [Ensayo de retorno](../tests/trip_copy_rollback.py)

En `66edf72`, la copia con los doce horarios ocupó **10.510 bytes**. La exportación, la revisión y los dos envíos de la misma propuesta alcanzaron **24,4 MiB en ARM64** y **24,4 MiB en AMD64**, sin procesos terminados por falta de memoria. Son picos del contenedor de la aplicación en GitHub. El consumo del host y la carga simultánea de otros servicios corresponden al piloto. [Registro ARM64](https://github.com/Ulzuhan/trippanel/actions/runs/46966307895/job/143769580076) · [Registro AMD64](https://github.com/Ulzuhan/trippanel/actions/runs/46966307895/job/143769580349)

Las notas se cargan al abrir el cuaderno. Cada página de la lista devuelve hasta 25 títulos. Al abrir una nota se consulta su texto. El HTML y el ZIP recorren las notas seleccionadas una por una. La CI crea 256 notas de casi 8.000 caracteres, arranca un contenedor nuevo con 384 MiB de límite y la swap desactivada, consulta la primera página, descarga 128 notas personales en HTML y las 256 en ZIP. El job de cada arquitectura registra el pico del cgroup. El ensayo de retorno y restauración comprueba también el texto, la visibilidad y la fecha de una nota personal. [Prueba de imagen](../tests/image_smoke.py) · [Retorno con SQLite](../tests/trip_copy_rollback.py)

### Memoria al importar un calendario

En los runners nativos de GitHub, la revisión `911c176` importó un calendario de 454.223 bytes con 200 eventos y volvió a cargarlo en el mismo viaje. El segundo recibo devolvió los mismos 200 borradores. El contenedor de la aplicación acababa de arrancar, tenía un límite de 384 MiB y la swap estaba desactivada. [Ensayo de imagen](../tests/image_smoke.py)

| Arquitectura | Pico del contenedor durante ambas cargas | Procesos terminados por falta de memoria |
| --- | ---: | ---: |
| ARM64 | 27,3 MiB | 0 |
| AMD64 | 28,3 MiB | 0 |

Las cifras proceden de `memory.peak` del cgroup de TripPanel. El mapa y OSRM no intervienen en la importación. Para dimensionar el Mac mini siguen siendo relevantes los ensayos de OCR, generación de PDF y rutas con los demás servicios del host activos. [Registro ARM64](https://github.com/Ulzuhan/trippanel/actions/runs/46895005389/job/143512594356) · [Registro AMD64](https://github.com/Ulzuhan/trippanel/actions/runs/46895005389/job/143512594489)

### Ejecución local del 2 de diciembre de 2026

Podman rootless ejecutó ambas candidatas de la entrega local `70deec9`, anterior a la incorporación de Account, sobre datos ficticios. El equipo de prueba era ARM64 y ejecutó AMD64 mediante emulación. Trivy 0.76.2, con su base del 2 de diciembre, devolvió cero hallazgos HIGH o CRITICAL con corrección disponible para los dos runtimes. Los digests siguientes identifican los manifiestos OCI locales ensayados.

| Arquitectura | Manifiesto ensayado | Resultado |
| --- | --- | --- |
| linux/arm64 | `sha256:021b21628f1a0034a7ad699b77187687076416f117c2429b3890700eecbba94a` | Reinicio sobre el mismo volumen, controles de acceso, PDF, calendario y aviso correctos |
| linux/amd64 | `sha256:2a432669605cfaa19880eea98361366efab457d26c5fb0bef13ed93fdb318e5e` | Mismo ensayo correcto bajo emulación |

La promoción necesita los digests de los artefactos generados por los runners nativos y su atestación. Los artefactos locales sirven para contrastar el funcionamiento del empaquetado.

### Actualización y retorno con la entrega de Account

El 2 de diciembre se ensayó en Podman rootless la secuencia imagen anterior → candidata con Account → imagen anterior en modo local. El mismo volumen conservó la aprobación hecha con la candidata, la hora de las 13:00, un único aviso, el ICS y los bytes del billete. El lector siguió sin poder descargarlo después del retorno. Para repetirlo con esas imágenes en el almacén local, ejecuta `python3 tests/image_smoke.py --engine podman --arch ARQUITECTURA --candidate CANDIDATA --previous ANTERIOR` usando los repositorios `localhost/trippanel-account` y `localhost/trippanel-qa` con los digests de Podman de esta tabla.

| Arquitectura | Candidata · digest de Podman | Anterior · digest de Podman | Manifiesto del archivo OCI escaneado |
| --- | --- | --- | --- |
| ARM64 | `sha256:8175c8377dd4ffa16a115fb91a5e10d1bf542d6a2670dd35c5213e63e1f81615` | `sha256:e35db715ca7bc491026a8700da7a5c051b35e948c56f4e9d829a367d83a21d9f` | `sha256:94c711694c99686d1495703922c240eda82d65fee0bc192c203028be8c9ecde3` |
| AMD64 emulado | `sha256:2bed37eb93fba2d1cc16d65d307cc17b99a760feaa8cc1a37d4aa02ed4329d9b` | `sha256:9c96c016991128e0ef3e62f9fd8458688faee1ab6044fefcc10b1fda3a7d6691` | `sha256:d7b70a9598cc1ced3cfb95c708b3c5d790f54cee480ffced6145d420a801a065` |

Pasaron nueve pruebas de identidad dentro de cada runtime, con la red externa desactivada. Trivy 0.76.2 encontró cero vulnerabilidades HIGH o CRITICAL con corrección disponible en las dos exportaciones. El identificador de configuración de cada archivo exportado coincidió con el de la imagen ejecutada. La suite de aplicación pasó sus 29 pruebas con PyJWT 2.7 y la prueba móvil en Chrome recorrió la demo, la creación de un viaje, el cierre y la recuperación desde otro perfil.

La imagen anterior corresponde a la entrega local `70deec9`. El retorno de un servicio público con Account necesita una versión anterior compatible con su autenticación. Tras restaurar una copia con el comando de TripPanel, se requiere un nuevo inicio de sesión. El viajero recupera sus reservas, su rol y los billetes autorizados.

### Retorno de la instalación alojada con Account

El 2 de diciembre de 2026 se ensayó la entrega de avisos y huecos contra la versión anterior con Account (`7389e69`). En cada arquitectura el ensayo arrancó el servidor real de cada imagen en modo Account. Usó un emisor de prueba, dos navegadores y una base que permaneció en el volumen durante las tres fases. La candidata aprobó la reprogramación y añadió una estancia. Tras el retorno a la anterior, el titular recuperó la estancia, el aviso y el PDF idéntico. El lector conservó el viaje y la denegación del billete. También se verificaron otro inicio de sesión del titular y la denegación de una cuenta sin el grupo de TripPanel. [Ensayo por fase](../tests/account_image_phase.py) · [Ejecución en CI](../tests/image_smoke.py)

| Arquitectura | Candidata en Podman | Retorno en Podman | Manifiesto OCI escaneado |
| --- | --- | --- | --- |
| ARM64 | `sha256:8446a708303b1129a31d2c11d8e28fc24abc9eded037480c572ab3d3b79909aa` | `sha256:8175c8377dd4ffa16a115fb91a5e10d1bf542d6a2670dd35c5213e63e1f81615` | `sha256:4565d81d22bbf4c6f86422930eb434d88afa54aeaef750886391e5a6459fe0ce` |
| AMD64 emulado | `sha256:054f81308bd49ae21eccdf1683362f34f950864cba152a8067d0c87dbeea6075` | `sha256:2bed37eb93fba2d1cc16d65d307cc17b99a760feaa8cc1a37d4aa02ed4329d9b` | `sha256:cfba4fdf4e7792ad43784f0cdabd2f0a46d4dd4d0e3e312d720adc3ac1f65270` |

Para repetir la prueba local usa `tests/image_smoke.py` con la candidata `localhost/trippanel-alerts@sha256:…` y la anterior `localhost/trippanel-account@sha256:…`. Cada candidata pasó nueve pruebas de identidad y once de agenda y correo con SMTP local. Trivy 0.76.2 registró cero vulnerabilidades HIGH o CRITICAL corregibles en las dos exportaciones. El identificador de configuración de cada archivo coincidió con el de la imagen ejecutada. En Chrome móvil se comprobó la creación de una estancia desde el hueco y el alta, verificación, cambio de preferencias y baja de los avisos.

Para el correo saliente se ha elegido el relay de KaiCorp. El operador autorizará el remitente y aprovisionará la credencial de TripPanel al dar de alta el servicio. Las variables SMTP se inyectan en el proceso web desde el almacén del host. El reconciliador seguirá teniendo un solo proceso de aplicación con acceso al volumen. El servicio SMTP de laboratorio recibe únicamente direcciones ficticias. [Configuración del correo de salida](../README.md#configurar-el-envío)

### Avisos Web Push

El perfil inicial conserva el límite de 384 MiB para TripPanel. Web Push comparte el proceso y el trabajador de correo. Si ambos canales están apagados, el servidor arranca sin trabajador de avisos. El cifrado se carga cuando se configura Web Push. La CI mide por arquitectura el pico del contenedor tras arrancar y consultar el estado con el canal apagado, y tras arrancar, dar de alta y dar de baja un dispositivo con el canal encendido. [Ensayo de la imagen](../tests/image_smoke.py)

La CI de `9449aa8` midió estos picos del contenedor sobre el mismo volumen de viajes. El límite fue de 384 MiB y la swap estuvo desactivada. El alta utilizó una suscripción de prueba. [Ensayo ARM64](https://github.com/Ulzuhan/trippanel/actions/runs/46976063504/job/143806494052) · [Ensayo AMD64](https://github.com/Ulzuhan/trippanel/actions/runs/46976063504/job/143806494204)

| Ensayo | ARM64 | AMD64 |
| --- | ---: | ---: |
| Arranque y consulta con Web Push apagado | 24,6 MiB | 24,3 MiB |
| Arranque, alta y baja con Web Push activado | 26,3 MiB | 27,0 MiB |
| OCR de 24 megapíxeles e impresión PDF concurrentes, en otro ensayo | 235,2 MiB | 235,0 MiB |

En la vuelta a `db973aa`, la revisión anterior pudo aprobar el cambio de las 13:00 sobre el mismo volumen. Al reactivar la candidata, la cola produjo una sola entrega. Para restaurar copias que incluyan suscripciones locales usa el `recovery.py` que incorpora Web Push. La utilidad anterior desconoce esas suscripciones locales. En el ensayo de Account, las dos utilidades restauraron los viajes con cero altas push y con las referencias de SQLite íntegras.

1. Para habilitar este canal, guarda una clave de firma P-256 específica en `TRIPPANEL_PUSH_PRIVATE_KEY` y una dirección operativa con el prefijo `mailto:` en `TRIPPANEL_PUSH_CONTACT`. Inyecta ambas desde el fichero de entorno protegido del servicio. La imagen incluye PyJWT, cryptography y http-ece. En un equipo con cryptography, estos comandos guardan la clave fuera del repositorio y conservan cualquier clave previa en ese destino.

   ```sh
   mkdir -p -m 700 "$HOME/.config/trippanel"
   (umask 077; set -C; python3 -c 'import base64; from cryptography.hazmat.primitives.asymmetric import ec; n=ec.generate_private_key(ec.SECP256R1()).private_numbers().private_value; print(base64.urlsafe_b64encode(n.to_bytes(32,"big")).decode().rstrip("="))' > "$HOME/.config/trippanel/vapid.key")
   ```

2. Los navegadores suscriben por HTTPS y eligen su servicio de entrega. TripPanel admite los endpoints Web Push de FCM, Mozilla y Apple. El proveedor recibe un mensaje cifrado con AES128GCM y un token VAPID firmado para su origen. Los reintentos tras una respuesta temporal respetan la caducidad del aviso y `Retry-After`. Si se pierde la respuesta después de enviar, la cola marca la entrega como incierta. Una suscripción caducada se elimina cuando el proveedor responde 404 o 410. [Entrega Web Push](https://datatracker.ietf.org/doc/html/rfc8030) · [Cifrado](https://datatracker.ietf.org/doc/html/rfc8291) · [VAPID](https://datatracker.ietf.org/doc/html/rfc8292)
3. En el piloto autorizado, activa un navegador de pruebas y la app de pantalla de inicio en iPhone. Aprueba un cambio ficticio con la web cerrada. Registra qué notificación recibió cada dispositivo y si abrió el viaje correcto. Repite tras cerrar sesión y tras la baja. La CI verifica las firmas, descifra la carga y entrega un evento al service worker en Chromium. La recepción por los proveedores públicos y en teléfonos físicos queda pendiente del piloto. [Configuración de Apple](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers)

### Actualizar una instalación que ya recibe avisos de cambio

La revisión `9b80d65` podía dejar una propuesta de correo con la nueva hora y omitir el cambio de día. Al aprobar un aviso pendiente, TripPanel contrasta el correo original con los campos que vio el revisor. Si difieren, conserva el horario, sustituye la propuesta antigua por un registro de historial y devuelve el identificador del aviso revisado. La interfaz web y MCP requieren revisar ese aviso antes de una aprobación. Las reglas automáticas existentes conservan su plantilla de un solo día.

El ensayo crea la propuesta incompleta en la versión anterior, actualiza, repite el primer intento y abre el mismo aviso desde otro viajero. Vuelve al servidor anterior, aprueba la propuesta completa y restaura el volumen en la candidata. Comprueba las dos fechas, el número de vuelo y un solo aviso por viajero. [Ensayo de actualización, retorno y restauración](../tests/mail_schedule_rollback.py)

### Alta del correo saliente en KaiCorp

La decisión para TripPanel es usar el relay de correo de KaiCorp Labs. En el commit `cc3581c` de infraestructura, la configuración de referencia de identidad usa **Resend por SMTP**, puerto **587**, usuario `resend` y remitente `no-reply@kaicorplabs.com`. TripPanel propone ese remitente para el alta. El dominio y el encaminamiento del correo **entrante** de reservas siguen pendientes. [Configuración de identidad de KaiCorp](https://github.com/Ulzuhan/kaicorplabs-infra/blob/cc3581c0a47bb7dd3b5c8a360907d799c0516512/ref/supabase-kaicorplabs/docker-compose.yml#L130-L135) · [Contrato SMTP de Resend](https://resend.com/docs/send-with-smtp)

1. Confirmar el remitente autorizado en el dominio verificado. Crear una credencial de envío propia de TripPanel, limitada al dominio cuando corresponda. Guardarla como `TRIPPANEL_SMTP_PASSWORD` en el entorno privado referenciado por la ficha CD v2. El ejemplo versionado deja ese valor vacío. [Perfil del servicio](../deploy/kaicorp-smtp.env.example) · [Gestión de claves del relay](https://resend.com/docs/dashboard/api-keys/introduction)
2. Incorporar los valores de la plantilla al entorno del servicio junto a los de Account y verificar que desde la red asignada se permite conectar con `smtp.resend.com:587`. TripPanel comprueba el certificado y negocia STARTTLS antes de autenticarse. Para rotar la clave, actualizar el secreto de TripPanel, recrear el contenedor con ese entorno y comprobar el nuevo envío. [Runbook de secretos de KaiCorp](https://github.com/Ulzuhan/kaicorplabs-infra/blob/cc3581c0a47bb7dd3b5c8a360907d799c0516512/runbooks/secretos-y-copias.md)
3. Durante el alta autorizada, suscribir una dirección de pruebas controlada por el operador, recibir el código y un único aviso de cambio de un viaje ficticio. Registrar por separado la aceptación SMTP y la recepción en ese buzón. Dar de baja la suscripción al terminar.

El ensayo `python3 -m unittest discover -s tests -p test_kaicorp_relay.py -v` lee el perfil, comprueba el rechazo de una contraseña ausente, levanta un relay privado en loopback y verifica STARTTLS y AUTH con un certificado y una contraseña efímeros. Comprueba también el rechazo de una credencial incorrecta. La entrega al relay corporativo y la llegada al buzón real corresponden al alta. [Prueba del perfil de KaiCorp](../tests/test_kaicorp_relay.py)

### Ensayo de la aplicación con estimaciones de traslado

Para la revisión `fb957e3` se ensayó la actualización desde la imagen de avisos, el retorno y la reactivación de la candidata sobre el mismo volumen. La estimación personal volvió a aparecer con los mismos minutos y los permisos del billete siguieron vigentes. Los 22 archivos de código, interfaz y datos de ejemplo bajo `/app` coincidieron byte a byte con el checkout en ambas imágenes. Trivy registró cero vulnerabilidades HIGH o CRITICAL con corrección disponible en los siguientes archivos OCI. [Prueba de actualización y retorno](../tests/image_smoke.py)

| Arquitectura local | Manifiesto OCI de TripPanel |
| --- | --- |
| ARM64 | `sha256:2c20bce40dfbe2657f75323d16b2aadb77bc03e023148f0e9f6eedda382809ac` |
| AMD64 emulado | `sha256:72edfae85f06a3efc13bd4948d9239bb1374b8d33f0f4130736e753d1e205cc6` |

La revisión `6e72bd4` añade la exportación portátil. Se ensayó actualización, retorno a la imagen de conexiones y reactivación, en Podman rootless con la raíz en solo lectura y el volumen existente. Desde la candidata reactivada, Alex descargó el ZIP con el PDF original y el margen guardado. Noa recibió una denegación al solicitar ese billete. Trivy registró cero vulnerabilidades HIGH o CRITICAL con corrección disponible en los dos archivos OCI comprobados.

| Arquitectura local | Manifiesto OCI de TripPanel con exportación |
| --- | --- |
| ARM64 | `sha256:75998eccbc78c9fdb9fc4a7739fc8624123e592bd704ea9ac708fca36bec3490` |
| AMD64 emulado | `sha256:0004fb8dfb5f343bd6e69532e7a7aa2ac2689a1be863c15f7b8e06c81e2fb754` |

### PDF del itinerario

La imagen incluye WeasyPrint y las fuentes del itinerario. El PDF se genera dentro del contenedor a partir de los horarios confirmados y de la vista autorizada del viajero. El formulario permite elegir la agenda del grupo o la personal con sus conexiones. Localizadores y notas requieren una selección explícita. [Descarga desde la aplicación](../README.md#descargar-el-itinerario-en-pdf)

La revisión `dbc3b0e` se ensayó con el límite de 384 MiB de la ficha de KaiCorp. En el primer intento dos procesos de conversión en paralelo agotaron la memoria al imprimir texto japonés. La aplicación ahora admite una conversión en curso y una en espera. Las dos descargas simultáneas de un viaje de treinta días terminaron en ambas arquitecturas. La prueba abre cada PDF con Poppler y comprueba el nombre japonés, la última fecha y la paginación. En el mismo ensayo se verificaron el retorno a la versión anterior y la reactivación con el volumen original. Trivy registró cero hallazgos HIGH o CRITICAL con corrección disponible. [Ensayo reproducible](../tests/image_smoke.py)

| Arquitectura del laboratorio | Pico de memoria del contenedor | Manifiesto del archivo OCI |
| --- | ---: | --- |
| ARM64 | 321,2 MiB | `sha256:87a9a7a89f2345973f80a090315a739bd171a5eb07885bdc75a276428a61c1e8` |
| AMD64 emulado | 384 MiB | `sha256:f19ec27a0db288c087991cb09b7a111546aff267561bbef73356b905cca77de4` |

El pico incluye la caché de páginas. El ensayo emulado alcanzó el límite configurado. Queda contrastar el consumo con carga representativa en el host antes del alta.

### Tareas y equipaje en una instalación existente

`d8e56ec` incorpora la tabla `checklist` al arrancar. El ensayo comenzó con la imagen del itinerario PDF y su volumen. En la candidata, Alex creó un elemento personal y lo marcó como listo. Tras el retorno a la imagen anterior y la reactivación de la candidata sobre el mismo volumen, Alex recuperó el elemento listo en la versión 2 y la lista de Noa siguió vacía. Una prueba independiente restauró una copia SQLite tomada con el diario WAL activo y comprobó los mismos permisos. [Ensayo de actualización](../tests/image_smoke.py) · [Prueba de restauración](../tests/test_recovery.py)

| Arquitectura del laboratorio | Manifiesto OCI con preparativos | Hallazgos HIGH o CRITICAL corregibles de Trivy |
| --- | --- | ---: |
| ARM64 | `sha256:ce0c944d0913f1f8517b7c65f21a5f6ac1ec23a4be4d7382352b5b064863aef7` | 0 |
| AMD64 emulado | `sha256:44aab080f6e4998d9022aade6bd0c175de890587e35e2dad092a79a831df2bcf` | 0 |

### Costes por moneda en una instalación existente

La revisión `f55b144` añade la tabla `costs` al arrancar y sirve el catálogo de monedas desde la propia imagen. En el ensayo, Alex vinculó un coste personal de 1.250,25 PHP al ferry. Después de volver a la imagen de preparativos y reactivar la candidata con el mismo volumen, Alex recuperó el total y Noa siguió viendo una lista vacía. La restauración independiente de SQLite también conservó un coste con sus decimales. [Prueba de actualización y retorno](../tests/image_smoke.py) · [Prueba de restauración](../tests/test_recovery.py)

| Arquitectura del laboratorio | Manifiesto OCI con costes | Hallazgos HIGH o CRITICAL corregibles de Trivy |
| --- | --- | ---: |
| ARM64 | `sha256:3ea54c6e82e11106b1fc1246ef4fdb6c0a0deb168fb54fc00df745de52f72334` | 0 |
| AMD64 emulado | `sha256:a062a97f617da82c78238a96520326e57cc9c2a7ae0faa5cd7d7ec7ffa9f7e7b` | 0 |

### Historial personal de vuelos

El historial se calcula a petición en SQLite y devuelve hasta 25 tramos por página. La tabla `flight_outcomes` guarda el estado personal y la revisión de la reserva. El índice `joined_trips` permite buscar los viajes de una sesión. Las copias de SQLite incluyen las marcas. La revisión anterior puede seguir abriendo las reservas y aprobar cambios sobre el mismo volumen. Al volver a la candidata, las marcas de una revisión anterior del vuelo vuelven a **Por confirmar**.

En el ensayo local de 1.024 tramos entre ocho viajes, la primera página ocupó 8.025 bytes. SQLite localizó primero los viajes por el índice de sesión y después sus reservas por viaje. El ensayo de imagen crea los mismos 1.024 tramos por HTTP. Tras reiniciar la candidata, comprueba los totales, la primera y la última página, el tamaño de la respuesta, el pico del contenedor y los contadores de memoria con el límite de 384 MiB. [Ensayo de la imagen](../tests/image_smoke.py) · [Ensayo de retorno](../tests/flight_history_rollback.py)

### Almacenamiento y recuperación de la cartera personal

La cartera comparte el volumen SQLite de TripPanel. Cada entrada pertenece a una cuenta y un tramo. SQLite almacena una sola copia de cada archivo idéntico y elimina el contenido de la base activa cuando desaparece su última referencia. Los backups anteriores conservan sus datos durante el plazo de rotación habitual. Los enlaces de Google y los códigos de embarque del archivo son datos privados del viajero.

El servidor recibe archivos de hasta 4 MiB, limita a dos los envíos simultáneos entre la cartera y los lotes y recorre los recursos comprimidos por bloques de 64 KiB. OpenSSL comprueba localmente la firma sobre el manifiesto. El dispositivo decide si confía en el emisor al abrir el pase. Los enlaces de Google se guardan tal como los entrega el operador y el navegador visita Google cuando el viajero abre el suyo.

La CI ensaya tres viajeros que guardan el mismo archivo de algo más de 1 MiB, con dos solicitudes concurrentes. Mide el pico del contenedor, verifica la descarga y comprueba en SQLite que existe una sola copia. El ensayo de retorno parte de `5dae254`, aprueba allí un cambio de horario después de guardar los pases en la candidata y recupera el horario y la cartera personal al restaurar la base. [Ensayo nativo de la imagen](../tests/image_smoke.py) · [Retorno y restauración](../tests/wallet_rollback.py)

### Cruceros con escalas

Las etapas utilizan las reservas y los documentos del volumen SQLite. Al volver a la revisión `b9f325c`, cada etapa sigue siendo legible como un ferry con sus puertos, horarios y billete. El ensayo aprueba un cambio de salida con esa versión y después restaura la copia con la candidata. Comprueba que el calendario recupera los eventos de crucero y que el camarote sigue siendo privado. Las suscripciones a ferries y cruceros tienen filtros independientes para correo y Web Push. [Ensayo de retorno y restauración](../tests/cruise_rollback.py)

Los dos runners nativos crean un crucero de 200 etapas, comprueban las 199 escalas y descargan el billete compartido desde la última etapa. El ensayo registra el tamaño de la respuesta, el pico de memoria y los contadores de OOM bajo el límite de 384 MiB, con swap desactivada. [Ensayo de la imagen](../tests/image_smoke.py)

### Importación de un viaje por lotes

El perfil de 384 MiB conserva el mismo contenedor y volumen SQLite. El navegador calcula las huellas de los archivos secuencialmente y envía uno por petición. El servidor admite dos subidas de lote simultáneas y responde con HTTP 429 si ambas plazas están ocupadas. Las conversiones de documentos utilizan el turno compartido con la generación de PDF. El viajero puede continuar desde el recibo cuando haya capacidad.

El recibo contiene nombres, tamaños, huellas, etiquetas y referencias a las fuentes del aportante. Caduca a las 24 horas y la siguiente creación de un lote elimina los recibos caducados de la base activa. La retención física de copias depende de la rotación de backups. Las reservas confirmadas conservan sus fuentes. La web carga 25 borradores por página. El ensayo nativo importa 1.000 filas repartidas entre cinco CSV y un PDF, mide el pico del contenedor y comprueba la primera página y el borrador final de la página 41. [Ensayo de imagen](../tests/image_smoke.py)

Con 1.000 filas y un PDF, el contenedor alcanzó 26,5 MiB en ARM64 y 27,1 MiB en AMD64. La respuesta inicial pesó 4.344 bytes en ambas arquitecturas. [Resultados del CI para la carga por lotes](https://github.com/Ulzuhan/trippanel/actions/runs/46984427001)

El ensayo de retorno parte de la revisión `fdd0fbb`. Prepara dos archivos, procesa el primero, vuelve al servidor anterior y confirma allí la reserva. Tras restaurar la copia en la candidata, el recibo enlaza la reserva confirmada y permite preparar el segundo archivo. [Ensayo de actualización, retorno y restauración](../tests/batch_rollback.py)

## Mapa dentro de la web

La imagen de la aplicación incluye el fondo local de Natural Earth y Leaflet 1.9.4. Para ofrecer calles dentro de **Viaje**, configura `TRIPPANEL_STREET_TILES` en el entorno del servicio. Con el valor vacío se conserva el mapa local. Para usar el servicio estándar de OpenStreetMap, el valor es `https://tile.openstreetmap.org/{z}/{x}/{y}.png`. También se admite un proveedor OSM con una plantilla HTTPS, los tres índices en la ruta y acceso anónimo mediante CORS. El mapa muestra la atribución de OpenStreetMap y enlaza al proveedor configurado. Comprueba que esa atribución cumple sus condiciones antes de elegirlo. [Distribución de Leaflet](https://github.com/Leaflet/Leaflet/tree/v1.9.4) · [Licencia incluida](../web/vendor/leaflet/LICENSE)

Al pulsar **Mostrar calles**, el navegador pide las imágenes de la zona visible al proveedor. Este recibe la IP, la zona y el origen de la web. Los nombres de las paradas, los identificadores de viaje y los billetes permanecen en TripPanel. Los marcadores comparten los filtros de día, viajero, reservas e ideas. Las copias descargadas llevan Natural Earth cuando se marca **Incluir mapa**. El servidor público de OpenStreetMap carece de garantía de disponibilidad y prohíbe las descargas masivas o para uso offline. TripPanel respeta la caché HTTP del navegador. Si se necesita disponibilidad garantizada, el operador puede contratar alojamiento de teselas. [Política de las teselas públicas](https://operations.osmfoundation.org/policies/tiles/)

Para desplegar solo la vista de calles, configura `TRIPPANEL_STREET_TILES` en el entorno de la aplicación. Basta con el contenedor de TripPanel. El grafo de Filipinas y el contenedor OSRM hacen falta para calcular los kilómetros y minutos de conducción en KaiCorp.

El 2 de diciembre de 2026 se abrió el viaje ficticio de Filipinas en Chromium con OSRM apagado. Al pulsar **Mostrar calles**, el navegador recibió imágenes PNG por HTTPS del servidor público de OpenStreetMap y mostró cinco paradas y la atribución dentro de TripPanel. Para repetirlo, arranca la aplicación con la configuración anterior y abre **Viaje de ejemplo → Viaje → Mostrar mapa → Mostrar calles** en móvil.

En el ensayo local de `5cba529`, Chromium verificó la activación voluntaria, la atribución, los filtros, las peticiones al proveedor simulado y la recuperación del mapa local. En ambas imágenes se comprobaron los archivos distribuidos por Leaflet y se ensayó la actualización y el retorno sobre un mismo volumen. El escaneo local de Trivy contabilizó cero vulnerabilidades HIGH o CRITICAL con corrección disponible. [Prueba en navegador](../tests/street_map_browser.cjs) · [Prueba sobre la imagen](../tests/image_smoke.py)

| Arquitectura del ensayo | Manifiesto del archivo OCI con la vista de calles |
| --- | --- |
| ARM64 | `sha256:ed192abf3f67967dae79e5deab6dc775befa1cd858137874d66228e77d92db83` |
| AMD64 emulado | `sha256:2afdeb16a12ceea756d7963661d21dc61ffe57424af659c8b46a6652981791ae` |

## Motor de rutas autoalojado

KaiCorp ha elegido un motor propio para las estimaciones de traslado. TripPanel integra OSRM con el perfil de coche y el algoritmo MLD. La imagen de TripPanel parte de la variante Debian de OSRM `v26.11.0`, fijada por digest multiarch, y actualiza sus paquetes de sistema. El motor se ejecuta con UID y GID 1001. Cada runner construye y escanea con Trivy los mismos bytes que han procesado el mapa de prueba. Ambos paquetes comparten el tag de la release. El operador decide cuándo actualizar el motor y el grafo que utiliza. [Imagen del motor](../deploy/osrm/Dockerfile) · [Release de OSRM](https://github.com/Project-OSRM/osrm-backend/releases/tag/v26.11.0) · [Procesamiento de grafos MLD](https://github.com/Project-OSRM/osrm-backend#quick-start)

El navegador consulta a TripPanel cuando el viajero pulsa el botón. El servidor comprueba la sesión, el permiso de aportación, las dos reservas consecutivas y la visibilidad de las paradas antes de enviar sus coordenadas al origen privado configurado. La petición al motor contiene dos puntos y un radio máximo de 250 m para localizar la vía en cada extremo. Se omiten geometría, indicaciones y alternativas. Sin cobertura o sin respuesta, el formulario permite introducir una estimación manual. Los cálculos de conducción usan los datos del grafo y excluyen el tráfico en directo, la espera para desembarcar y el recorrido hasta el mostrador. [Cliente del motor](../routing.py) · [API de rutas de OSRM](https://project-osrm.org/docs/v5.24.0/api/#route-service)

### Ensayo aislado

Ejecuta `python3 tests/osrm_smoke.py --engine podman` desde el checkout, con Podman rootless. El ensayo prepara un volumen temporal con una carretera ficticia, ejecuta `osrm-extract`, `osrm-partition` y `osrm-customize`, arranca el motor y levanta TripPanel en loopback. Verifica la ruta, una parada fuera de cobertura, el acceso denegado al lector y que la consulta aún no cambia la estimación guardada. El ensayo local ARM64 devolvió **8.310 m y 16 minutos** para esa carretera. Esa cifra corresponde exclusivamente a los datos de ensayo. La CI ejecuta el mismo procedimiento en ambos runners nativos. [Datos ficticios](../fixtures/routing-network.osm) · [Prueba real de OSRM](../tests/osrm_smoke.py)

La variante Debian actualizada del motor pasó el ensayo de la carretera en ambas arquitecturas. Trivy registró cero vulnerabilidades HIGH o CRITICAL con corrección disponible en los dos archivos OCI ensayados. Los manifiestos locales fueron `sha256:54d6441a412ef243d34bdeaa4417404001211e4d44d12a1c2f84fbfc3158ef21` en ARM64 y `sha256:057714b4e0b1b093e49311aef7907cd641e9e6d8e948b05ba6f74986ec1fdada` en AMD64 emulado. La publicación genera las referencias de registro que recoge infraestructura.

Para **Ordenar paradas**, el criterio de distancia se calcula en el navegador, incluso en la copia HTML. Con el criterio de conducción, TripPanel comprueba el día, los permisos, la revisión de las reservas y las coordenadas antes de enviar una sola consulta al servicio `table` de OSRM. La consulta contiene entre dos y diez puntos con radio de 250 m. Cada sentido tiene su propio tiempo. Un tramo sin carretera se excluye al buscar el orden. Si ninguna combinación enlaza todas las visitas, el viajero recibe ese resultado. El navegador evalúa el orden de las visitas con dos extremos fijos. Con ocho visitas, las dos tablas del cálculo ocupan 20.736 bytes en total. [Servicio de tablas de OSRM](https://project-osrm.org/docs/v5.24.0/api/#table-service) · [Cálculo del orden](../web/day-route.js)

### Publicación y admisión del motor opcional

Un tag Git `vX.Y.Z` prepara `ghcr.io/ulzuhan/trippanel:X.Y.Z` y `ghcr.io/ulzuhan/trippanel-routing:X.Y.Z`. El publicador coteja las dos versiones que ya existan en el registro, promueve primero el motor y deja para el final la etiqueta de la aplicación que observa el CD. Si una ejecución se interrumpe entre ambos paquetes, el reintento reconoce la primera etiqueta por su digest. Si encuentra una etiqueta ocupada por otro contenido, termina antes de escribir. [Promoción de versiones](../scripts/promote_images.py)

El ensayo local del 2 de diciembre usó los cuatro runtimes ya escaneados e índices que conservaban los manifiestos de ambas arquitecturas. Con Skopeo 1.13.3 y un registro de Ubuntu 24.04 en loopback se comprobaron la primera promoción, el segundo intento de la misma versión, la recuperación con solo el motor etiquetado y el rechazo de un conflicto en la aplicación. El CI ejecuta ese ensayo sobre los índices que generan sus propios runners. La publicación de `v0.1.0` completó la firma y la verificación de las atestaciones para ambos paquetes. [Ensayo del registro](../tests/registry_smoke.py) · [Primera publicación](https://github.com/Ulzuhan/trippanel/actions/runs/47070999460)

El esquema CD v2 de KaiCorp exige que el nombre de la imagen de una ficha coincida con el repositorio de origen. La ficha `trippanel` cubre la aplicación. El motor es una dependencia privada opcional que se incorpora al lanzador de forma supervisada junto con el grafo. Para ese alta, el siguiente comando usa el paquete de CD v2 instalado, su `gh` y su raíz de confianza. Comprueba el tag, el commit en `main`, los dos workflows, la atestación del índice y las etiquetas del manifiesto ARM64. Devuelve la referencia por digest que se puede fijar en el lanzador. [Esquema de fichas](https://github.com/Ulzuhan/kaicorplabs-infra/blob/cc3581c0a47bb7dd3b5c8a360907d799c0516512/deploy/cd/ficha.py) · [Verificador de KaiCorp](https://github.com/Ulzuhan/kaicorplabs-infra/blob/cc3581c0a47bb7dd3b5c8a360907d799c0516512/deploy/cd/github.py) · [Verificación del motor](../scripts/kaicorp_routing_image.py)

```sh
python3 scripts/kaicorp_routing_image.py --cd-package "$PAQUETE_CD_INSTALADO" --tag "$TAG_RELEASE"
```

### Ensayo regional de Filipinas

El 2 de diciembre de 2026 se procesó el extracto completo de Filipinas fechado el 1 de diciembre. El PBF ocupó 615.786.857 bytes. Su MD5 coincidió con el publicado por Geofabrik y su SHA-256 fue `ba568cc859b9b196d0aa6eaac75180ab71e881a6c3a3db8cd4149db3cbb250cd`. El motor usó el perfil de coche de la imagen ARM64 ensayada, dos CPU y el algoritmo MLD. [Extracto de Geofabrik](https://download.geofabrik.de/asia/philippines/philippines-261201.osm.pbf) · [Checksum del proveedor](https://download.geofabrik.de/asia/philippines/philippines-261201.osm.pbf.md5)

| Fase | Tiempo | Pico de memoria del contenedor | Tamaño de las piezas al acabar |
| --- | ---: | ---: | ---: |
| Extracción | 178,67 s | 6,92 GiB | 1.532.918.416 bytes |
| Partición | 28,03 s | 1,62 GiB | 1.572.238.992 bytes |
| Personalización | 9,91 s | 1,54 GiB | 2.018.662.544 bytes |
| Servicio y tres consultas de aceptación | — | 2,46 GiB | Grafo montado en solo lectura |

El primer intento de extracción terminó durante la expansión de aristas con un límite de 5 GiB. El segundo terminó las tres fases en 3 min 37 s con un límite de 11 GiB en una máquina de 12 GiB. Para servir el grafo bastó un contenedor con un límite de 3 GiB en estas pruebas secuenciales. Los picos corresponden al contador `memory.peak` de cgroup, que incluye caché de páginas. El tamaño final del grafo fue 1,88 GiB. Conservar simultáneamente dos ediciones del mismo tamaño requiere aproximadamente 3,76 GiB en disco solo para los grafos. La concurrencia de producción necesita su propia medición.

| Consulta del ensayo | Distancia | Tiempo calculado |
| --- | ---: | ---: |
| Manila | 2.228 m | 4 min |
| Dávao | 5.046 m | 14 min |
| Cebú, entre dos puntos de carretera próximos al puerto y al aeropuerto | 25.000 m | 33 min |

En Cebú los puntos redondeados de la demo quedaban a 256 y 377 metros de una vía apta. La API devolvió 422 con su radio de 250 metros. En la sesión de Alex se corrigieron los dos puntos, se calculó el traslado y se guardó esa estimación. Con 25 minutos entre llegada y cierre, la aplicación devolvió **−8 minutos de margen**. Son tiempos de conducción calculados sobre esa edición del mapa. [Prueba a través de la API](../tests/philippines_routes.py)

### Presupuesto de memoria del Mac mini

Los planos de terminales viajan con la aplicación. El navegador pide al propio TripPanel un archivo de unos 16 kB al abrir el primer plano del vuelo y lo reutiliza al cambiar de aeropuerto o planta. La copia HTML con mapa lo incorpora para consultarlo en modo avión. El Mac mini sirve el archivo estático. [Cobertura y ensayo de terminales](prueba-de-aceptacion.md#planos-de-terminales-en-filipinas)

Para consultar la puntualidad, el perfil inicial ofrece enlaces públicos por tramo. Su coste de API es cero y el Mac mini no sondea a ningún proveedor. La web externa se abre cuando el viajero pulsa el enlace. [Consulta por número y fecha](prueba-de-aceptacion.md#consultar-el-estado-de-un-vuelo-sin-coste)

El primer despliegue usa **solo TripPanel, con un límite de 384 MiB**. El navegador pide las calles al proveedor cuando se pulsa **Mostrar calles**. La agenda admite intervalos de traslado manuales. El perfil inicial deja las dos variables de OSRM vacías y la ficha CD v2 solo instala la aplicación. [Entorno inicial](../deploy/kaicorp-routing.env.example) · [Ficha de CD](../scripts/kaicorp_service.py)

La ficha de TripPanel pide `memory: 384m` y `no_swap: true`. En infraestructura `8705c64`, CD v2 traduce esos valores a `--memory 384m --memory-swap 384m` al crear el contenedor. Para generar esa ficha con `v0.1.0`, pasa `--no-swap`. En `v0.2.0` está activado por defecto. Durante el alta, verifica dentro del contenedor creado por el reconciliador que `/sys/fs/cgroup/memory.max` vale `402653184` y `/sys/fs/cgroup/memory.swap.max` vale `0`. [Generador de la ficha](../scripts/kaicorp_service.py) · [Argumentos que aplica CD v2](https://github.com/Ulzuhan/kaicorplabs-infra/blob/8705c644fcddc62a639189ccc4a6964a68f2a140/deploy/cd/ficha.py#L231)

El Mac mini de 8 GB tiene 7.544 MiB de RAM utilizables. El 2 de diciembre de 2026 se consultaron los contadores del host por SSH en modo de lectura. La primera muestra dio 3.928 MiB disponibles y 1.224 MiB de swap ocupada. En otra ventana de 20 segundos hubo entre 3.996 y 4.040 MiB disponibles, PSI de memoria `avg60=0.00` y los contadores de entrada y salida de swap permanecieron estables. Son muestras puntuales con los servicios habituales. El vigilante de KaiCorp pide al menos 1.536 MiB disponibles y PSI `avg60 < 5`. El perfil original del motor (2,46 GiB medidos) más el límite de TripPanel habría dejado unos 1.021 MiB en la primera muestra si ambos consumos coincidieran. La preparación del grafo nacional, con su pico de 6,92 GiB, corresponde a otro equipo.

**Motor opcional en disco.** En laboratorio se copió el mismo grafo nacional de 1,88 GiB a un volumen Linux nativo y se verificaron sus componentes con `graph.sha256`. Una VM ARM64 de 2 GiB se reinició antes de cada ensayo para vaciar su caché Linux. OSRM usó `--mmap=1`, un hilo y una CPU. Las consultas pidieron distancia y duración sin indicaciones, geometría, puntos devueltos ni pistas para repetir la consulta. El límite de memoria y el límite conjunto de memoria y swap tuvieron el mismo valor. Se verificó `memory.swap.max=0` dentro del contenedor.

| Límite de OSRM | Pico del cgroup | p95 en dos ensayos | Peor respuesta de la serie con cuatro clientes | Swap y eventos OOM |
| --- | ---: | ---: | ---: | --- |
| 128 MiB | 128 MiB | 495 y 499 ms | 512 ms | 0 |
| 256 MiB | 256 MiB | 1.360 y 1.374 ms | 1.439 ms | 0 |

Cada ejecución consultó Manila, Dávao, Cebú y dos trayectos interurbanos de 258 y 143 km. Después repitió esas cinco rutas 120 veces con cuatro clientes, con los mismos minutos y metros en cada repetición. El viaje de Cebú conservó sus 33 minutos de conducción y su margen de −8 minutos. Ambos límites se alcanzaron al cargar páginas del grafo. En el perfil de 128 MiB quedaron unos 4–5 MiB de memoria anónima al final. La lectura bajo demanda traslada parte del coste al almacenamiento. La latencia en el SSD del Mac mini durante copias o carga de otras aplicaciones queda por medir. [Ensayo reproducible](../tests/routing_memory.py)

Para medir el planificador se usó el grafo ya construido de Filipinas en la VM ARM64 de 2 GiB. Con diez paradas distintas de Cebú, la primera tabla tardó **233 ms**. Después se enviaron 24 consultas con cuatro clientes concurrentes. Todas devolvieron la misma matriz, con **798 ms en el percentil 95** y **834 ms de máximo**. El contenedor alcanzó su límite de **128 MiB**. Terminó con 3,6 MiB de memoria anónima, 122,6 MiB de páginas de archivos, cero swap y cero eventos OOM. Se puede repetir con `python3 tests/routing_memory.py --day-route --image "$IMAGEN_MOTOR" --volume "$VOLUMEN_GRAFO" --memory-mib 128` tras arrancar la VM. Estas medidas corresponden al motor opcional del laboratorio. El perfil inicial del Mac mini calcula la distancia en el navegador. [Ensayo regional reproducible](../tests/routing_memory.py) · [Imagen ARM64 utilizada](https://github.com/Ulzuhan/trippanel/actions/runs/46967560761/job/143774188162)

En la preparación del ensayo, OSRM 26.4 rechazó el formato del grafo construido con 26.11. La imagen verificada de OSRM 26.11 lo abrió con sus 26 archivos de grafo idénticos por SHA-256 al original. Al copiarlo a un volumen Linux, conserva permisos de lectura de los archivos para el UID 1001 y comprueba una consulta con la imagen y el volumen que se van a promover. Así se puede validar el par sin repetir la extracción nacional.

También se ensayaron **las dos imágenes ARM64 juntas**, en esa VM de 2 GiB con red privada y swap desactivada en ambos contenedores. Mientras TripPanel preparaba dos PDF de un viaje de treinta días, se consultó el traslado de Cebú a través de la aplicación. Las 14 consultas devolvieron 33 minutos, la más lenta en 77 ms, y se descargaron ambos documentos. El pico individual fue de **234 MiB en TripPanel y 128 MiB en OSRM**, con cero eventos OOM. Se puede repetir con `python3 tests/philippines_routes.py --test-app-port "$PUERTO_APP_DE_ENSAYO"` sobre una instalación local desechable con el grafo preparado. Para repetir la serie del motor solo, usar `python3 tests/routing_memory.py --image "$IMAGEN_MOTOR" --volume "$VOLUMEN_GRAFO"` en una VM de laboratorio recién arrancada. [Carga conjunta](../tests/philippines_routes.py) · [Exportaciones PDF simultáneas](../tests/image_smoke.py)

**Documentos en la aplicación.** En ARM64, la versión anterior alcanzó 384 MiB al leer una captura de 24 megapíxeles mientras imprimía un itinerario internacional de treinta días. El kernel terminó un proceso y la importación devolvió HTTP 422. TripPanel comparte ahora un turno de trabajo entre la impresión y el OCR, admite una segunda petición en espera y pide reintentar la siguiente. Para el OCR conserva una copia de hasta seis megapíxeles y para la descarga conserva el original. En JPEG se reduce la resolución durante la decodificación. [Control de concurrencia](../document_work.py) · [Lectura de capturas](../capture.py)

La copia HTML sin conexión escribe los billetes uno a uno y codifica cada adjunto en fragmentos. Al superar 128 KiB se usa un archivo temporal en el volumen de datos, que se cierra al terminar o interrumpirse la descarga. Hay que disponer de espacio para las copias que se descarguen a la vez. El tamaño de los adjuntos en el HTML crece aproximadamente un tercio por la codificación Base64. Una selección que incluya un documento sin permiso se rechaza antes de enviar las cabeceras. [Generación de las copias](../server.py) · [Prueba de aceptación](prueba-de-aceptacion.md#captura-y-pdf-simultáneos-con-384-mib)

La descarga **Carpeta con billetes** escribe el ZIP en un archivo temporal del volumen. Cada original seleccionado se escribe una vez y la agenda guarda su ruta relativa. El 3 de diciembre de 2026, en la VM ARM64 de 2 GiB, se arrancó un contenedor nuevo sobre el volumen de un viaje con doce PDF distintos de más de 2 MiB cada uno. Con la base de `v0.1.0` y el servidor de la candidata, el ZIP ocupó **25.192.584 bytes**. Las doce huellas coincidieron con los originales. El pico del contenedor fue de **53,8 MiB**, con límite de 384 MiB, swap a cero y cero procesos terminados por falta de memoria. [Ensayo de las imágenes](../tests/image_smoke.py)

| Carga en el laboratorio ARM64 | Resultado | Pico de memoria del contenedor |
| --- | --- | ---: |
| PNG de 6.000 × 4.000 píxeles y PDF de treinta días con el contenedor recién arrancado | Se recuperaron el original y la hora de salida del ferry. La última página del itinerario contenía el día 30. | 354,6 MiB |
| Un JPEG CMYK de 24 megapíxeles recibido por correo en un contenedor dedicado | La revisión reconoció el ferry de las 09:50 y la descarga conservó los 1.954.900 bytes originales. | 152,7 MiB |
| Copia HTML de doce billetes de más de 2 MiB cada uno | Se descargaron 32 MiB de HTML y se verificó el SHA-256 de cada billete. El proceso web llegó a 40,8 MiB residentes. | 83,1 MiB |

Las medidas corresponden al cgroup completo, incluida su caché de archivos. Cada fila terminó con swap desactivada y cero procesos terminados por falta de memoria. El ensayo dedicado de correo corresponde a la revisión `ae59461`. Las otras dos medidas corresponden a `5acd45b`. [Ensayo de imagen](../tests/image_smoke.py)

La candidata `5acd45b` pasó la actualización y el retorno con el mismo volumen en ARM64 y AMD64 emulado. En AMD64, durante la secuencia de impresiones y OCR se alcanzó el límite de 384 MiB y todas las peticiones terminaron. Allí la copia HTML de doce billetes alcanzó 132,9 MiB en un contenedor recién arrancado. Ambas imágenes contienen la licencia MIT con KaiCorp Labs como titular. Trivy registró cero hallazgos HIGH o CRITICAL con corrección disponible en los manifiestos OCI locales de ARM64 (`sha256:895ed48dfc3a5aa81b9c49a7e3637eb051ac050d44e3ffbd85f85a07787ebef8`) y AMD64 (`sha256:ae5b5c7d21403748bd1487870a211b02f7d24675ff6bb9258b207cfc3adb4074`). [Licencia](../LICENSE)

Si se autoriza un piloto en el host, el candidato es **128 MiB para OSRM y 384 MiB para TripPanel**. Los 512 MiB son la suma de sus límites. Para el ensayo, observar `MemAvailable`, PSI, actividad de swap y latencia de ambos servicios durante arranque en frío, descargas PDF y copias. Conservar el suelo de 1.536 MiB de KaiCorp. Si el host pierde margen, detener el motor y vaciar las dos variables de OSRM al reiniciar TripPanel. El mapa de calles y las estimaciones ya guardadas siguen disponibles.

### Retirar el motor durante un viaje

En una VM Linux ARM64 con Podman sin root, verifica la pareja de imágenes y el volumen de Filipinas antes de proponer el piloto. El ensayo crea su propia red y un volumen temporal para los viajes. Comprueba los 26 archivos del grafo con la identidad del motor y monta los datos del mapa en solo lectura.

```sh
python3 tests/routing_withdrawal.py \
  --web "$IMAGEN_WEB" --motor "$IMAGEN_MOTOR" --graph "$VOLUMEN_GRAFO"
```

El ensayo guarda la ruta de Cebú y detiene OSRM mientras la web sigue atendiendo peticiones. Comprueba la sonda de salud, la consulta de la estimación guardada en el HTML y la edición manual. Después arranca la web con el motor deshabilitado sobre el mismo volumen, crea una instantánea y restaura la base en un archivo nuevo. Desde la web restaurada verifica la duración corregida, el billete del propietario, el permiso de la lectora y el calendario compartido mediante un enlace nuevo. [Ensayo de retirada y recuperación](../tests/routing_withdrawal.py)

El 4 de diciembre de 2026 se repitió el ensayo en una VM ARM64 de 2 GiB con las imágenes de GHCR por digest. En ambas versiones, la ruta guardada entre el ferry y el aeropuerto era de 33 minutos para una conexión con 25 minutos disponibles. Después de retirar el motor, Alex cambió la estimación a 40–55 minutos. El HTML y la base restaurada mostraron un margen de −30 a −15 minutos. La lectora conservó su rol y el calendario publicado de nuevo coincidió con el anterior byte a byte. [Imágenes de v0.2.0](https://github.com/Ulzuhan/trippanel/actions/runs/47111190466) · [Imágenes de v0.2.1](https://github.com/Ulzuhan/trippanel/actions/runs/47232607544)

| Versión | Pico de OSRM | Pico de la web durante la retirada | Pico de la web al hacer y restaurar la copia | Pico de la web arrancada sobre la restauración |
| --- | ---: | ---: | ---: | ---: |
| `v0.2.0` | 128 MiB | 33,4 MiB | 31,4 MiB | 22,1 MiB |
| `v0.2.1` | 128 MiB | 45,1 MiB | 31,2 MiB | 22,2 MiB |

Cada columna recoge el pico del cgroup durante esa fase. Los límites fueron 128 MiB para el motor y 384 MiB para la web, con cero swap y cero eventos OOM. La carga de este ensayo fue una conexión del viaje de aceptación. Las cargas de OCR y exportación tienen sus propias medidas en el presupuesto de memoria.

### Preparación del alta en KaiCorp

1. Para el piloto de rutas, preparar el grafo **fuera del Mac mini**, en una máquina de construcción con espacio para el extracto, los archivos intermedios y la salida. En el ejemplo, `RUTA_PBF` es el archivo verificado de esta edición, `NUEVO_GRAFO` un directorio de salida que aún no existe e `IMAGEN_MOTOR` la referencia inmutable de la imagen ensayada en el almacén del constructor. Cada actualización usa un directorio distinto. [Preparación y medidas](../scripts/build_routing_graph.py)

```sh
python3 scripts/build_routing_graph.py --engine podman --image "$IMAGEN_MOTOR" \
  --input "$RUTA_PBF" --sha256 ba568cc859b9b196d0aa6eaac75180ab71e881a6c3a3db8cd4149db3cbb250cd \
  --output "$NUEVO_GRAFO" --threads 2 --memory 11g
```

2. Transferir la salida junto con `build.json` y `graph.sha256` e importarla en un volumen nuevo. Asignar los archivos del volumen al UID/GID 1001 que ejecuta OSRM. En el grafo de Filipinas, `region.osrm.fileIndex` tenía modo 0700 y pertenecía al usuario del constructor. Al conservar ese propietario durante la primera importación, el motor carecía de permiso para leer el índice. Este ejemplo de Bash con GNU tar asigna el propietario al escribir el archivo de transferencia. Conserva el grafo original y la edición anterior.

   ```bash
   set -euo pipefail
   # GRAFO es el directorio transferido. PODMAN es el binario de Podman del entorno de destino.
   volumen=$("$PODMAN" volume create)
   tar --numeric-owner --owner=1001 --group=1001 -C "$GRAFO" -cf - . |
     "$PODMAN" volume import "$volumen" -
   # Para otra edición, usa la huella de graph.sha256 entregada por su constructor.
   lista=606536dd9a72f1adb2b36f33579986f07dea6ffd9087e08511af9a2ef2ac25fc
   "$PODMAN" run --rm --pull=never --network=none --read-only --cap-drop=all \
     --security-opt=no-new-privileges --memory=128m --memory-swap=128m \
     -v "$volumen:/data:ro" --entrypoint=sh "$IMAGEN_MOTOR" -ec \
     'test "$(id -u)" = 1001; cd /data; echo "$1  graph.sha256" | sha256sum -c -; sha256sum -c graph.sha256' sh "$lista"
   printf 'Volumen verificado: %s\n' "$volumen"
   ```
3. Con el piloto autorizado, incorporar el contenedor al lanzador con la imagen verificada, nombre `kaicorp-trippanel-routing`, red privada, raíz y grafo de solo lectura. Usar las opciones de Podman `--cpus 1 --memory 128m --memory-swap 128m --pids-limit 64`. El comando del motor es `osrm-routed /data/region.osrm --algorithm mld --mmap=1 -t 1 --disable-feature-dataset ROUTE_STEPS --disable-feature-dataset ROUTE_GEOMETRY --verbosity WARNING`. El puerto 5000 solo necesita ser accesible desde la red del servicio. Aplicar la comprobación de memoria y latencia anterior antes de promover.
4. Incorporar al entorno de TripPanel el origen privado y la edición del mapa. Probar las paradas corregidas con un viajero autorizado y comprobar el rechazo para el lector. Para repetir la aceptación en laboratorio, publicar el puerto del motor en loopback y ejecutar `python3 tests/philippines_routes.py --port "$PUERTO_LOCAL" --dataset "Filipinas · Geofabrik 2026-12-01"`. La aplicación y los datos del ensayo se crean de forma temporal. Quedan por fijar la frecuencia de actualización y el espacio disponible en el host. [Variables del servicio](../deploy/kaicorp-routing.env.example) · [Créditos de OpenStreetMap](https://www.openstreetmap.org/copyright)

## Carpeta IMAP opcional

El perfil inicial del Mac mini lleva el conector apagado. Para habilitarlo en una instalación, selecciona un proveedor con IMAPS y certificado de confianza. Configura el host fijo, el puerto TLS y una clave aleatoria de 32 bytes en el entorno privado. Puedes generar el valor con `openssl rand -base64 32` en el equipo que custodia los secretos. La contraseña de aplicación de cada usuario se cifra con AES-GCM y se vincula al miembro, viaje, proveedor, usuario y carpeta. Cambiar la clave requiere volver a enlazar las carpetas. El relay SMTP de avisos y el servidor de recepción por MX se configuran por separado. [Variables del conector](../deploy/kaicorp-imap.env.example)

Cada proceso atiende una conexión IMAPS a la vez. El lector consulta como máximo doce mensajes por pasada y omite los que superan 4 MiB antes de descargar su contenido. Cuando la carpeta está al día, el lector vuelve a consultarla a los 15 minutos. Si quedan mensajes, intenta continuar al cabo de un minuto. Guarda la posición después de cada mensaje y revalida los permisos antes de incorporarlo. El perfil con el conector apagado arranca sin hilo de consulta IMAP.

El ensayo de CI usa un Dovecot temporal con tres mensajes ficticios, confirma que solo entran los dos de la carpeta elegida y contrasta sus marcas en el servidor. El ensayo de la imagen mide la memoria de TripPanel en su propio cgroup con límite de 384 MiB y sin swap. El servidor de correo de prueba ocupa un contenedor separado. La prueba de retorno abre la misma base con la revisión `5d0a8d9`, recupera después el punto de lectura y restaura una copia con la candidata. La restauración mediante `recovery.py` elimina las conexiones personales antes del arranque y conserva los recibos. Protege las copias antiguas, que pueden contener credenciales cifradas, y custodia la clave por separado.

Al volver a `v0.1.0`, los recibos personales de precio y asiento conservan su texto y sus adjuntos en la bandeja del titular. Esa versión procesa las nuevas entradas como correo de reserva. Antes del retorno, pausa la lectura de las carpetas que reciben alertas y conserva en la cola del MTA los nuevos reenvíos marcados. Reanuda su importación con la versión que reconoce las alertas. Para repetir la prueba, ejecuta `python3 tests/imap_rollback.py --previous RUTA_AL_CHECKOUT_DE_V0.1.0`. El recorrido comprueba la lectura por el titular y el estado privado recuperado tras restaurar la base. [Prueba de retorno y recuperación](../tests/imap_rollback.py)

En la revisión `92876eb`, la importación de dos correos, incluida una confirmación de más de 1 MiB, y la segunda lectura de la misma carpeta alcanzaron **38,9 MiB en ARM64** y **39,5 MiB en AMD64**. Ambas pruebas terminaron con la swap desactivada y sin procesos terminados por falta de memoria. En la misma revisión, al comprobar dos itinerarios internacionales simultáneos, el máximo registrado en el contenedor fue de **235,5 MiB en ARM64**. Cada cifra corresponde a una carga distinta en un runner de GitHub. La capacidad con otros servicios del Mac mini se comprueba durante el piloto. [Medición ARM64](https://github.com/Ulzuhan/trippanel/actions/runs/46997115363/job/143880524222) · [Medición AMD64](https://github.com/Ulzuhan/trippanel/actions/runs/46997115363/job/143880524138)
