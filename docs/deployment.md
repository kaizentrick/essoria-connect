# Deployment and operations

## Docker

`docker compose up -d --build` builds the repository and runs one service as UID
1000 with a read-only root filesystem, a private data volume and a small temporary
filesystem. No database server, browser or message broker is needed.

Use the generated owner key locally:

```sh
docker compose exec essoria cat /data/admin.token
```

Account credentials for agents can be created while the service is running:

```sh
docker compose exec essoria node dist/cli.js token:create \
  --account Sales --permissions read,send --days 30 --out /data/sales.token
docker compose cp essoria:/data/sales.token ./sales.token
chmod 600 sales.token
```

The command prints the credential ID and expiry, never the credential itself.
Copy the file privately to the agent host. Revoke by its ID:

```sh
docker compose exec essoria node dist/cli.js token:revoke --id TOKEN_ID
```

Revoking an account key also invalidates OAuth grants derived from it on the next
authenticated request. Logout invalidates that account's keys through a new
credential epoch. Create new account keys after pairing again.

## HTTPS or a private connection

For an SSH connection, keep the default loopback binding:

```sh
ssh -N -L 8787:127.0.0.1:8787 your-user@your-server
```

Then browse `http://127.0.0.1:8787/dashboard`. Stdio/Bearer clients can also use this forward.
For remote OAuth clients use a stable public HTTPS origin.

For HTTPS with Caddy, use [examples/Caddyfile](../examples/Caddyfile), point DNS
to the server and set the exact origin before starting:

```sh
WA_PUBLIC_URL=https://whatsapp.example.com docker compose up -d --build
```

An existing Cloudflare Tunnel can forward the same origin to
`http://127.0.0.1:8787`. If cloudflared runs in a separate container, place both
services on a private Docker network and forward to `http://essoria:8787`.
Route the **whole origin**, including `/mcp`, `/authorize`, `/token`, `/register`,
`/revoke`, `/oauth/consent` and `/.well-known/*`. Interactive access screens in
front of `/mcp` can prevent server-side agents from connecting.

The application trusts loopback reverse proxies for rate limiting. Keep the application
port private and have the proxy replace forwarded headers. Authenticated browser
API requests must have the configured same origin; arbitrary cross-origin browser
requests are denied. Server-side agents do not need CORS.

## Environment

| Setting | Default | Meaning |
| --- | --- | --- |
| `WA_DATA_DIR` | XDG directory, `/data` in Docker | Private persistent state |
| `WA_HOST` | `127.0.0.1`, `0.0.0.0` in Docker | Listener binding |
| `WA_PORT` | `8787` | Listener port |
| `WA_PUBLIC_URL` | `http://127.0.0.1:8787` | Exact external origin, HTTPS remotely |
| `WA_MAX_MEDIA_BYTES` | `5242880` | Upload/download limit, up to 25 MiB |
| `WA_AUTO_START` | `true` | Resume accounts previously started; `false` disables startup resume |
| `WA_MASTER_KEY` | private `master.key` | Optional 64 hexadecimal character encryption key |
| `WA_ADMIN_TOKEN` | private `admin.token` | Optional owner access key, minimum 32 characters |
| `WA_SERVER_URL` | loopback port 8787 | Stdio bridge server origin |
| `WA_CLIENT_TOKEN_FILE` | `admin.token` | Stdio bridge credential file |
| `WA_CLIENT_TOKEN` | unset | Optional bridge Bearer credential; prefer a private file |

Run `init` once before source/systemd deployment. Existing key files are never
overwritten. Keep files private (0600) and the data directory private (0700).
Prefer the generated files over environment secrets. Never commit session data,
credentials, QR payloads or production backups.

## systemd

Install Node 24+, build under `/opt/essoria`, create a dedicated
`essoria` OS user and `/var/lib/essoria` owned by it (0700). Run
`WA_DATA_DIR=/var/lib/essoria node /opt/essoria/dist/cli.js init` as that
user. Adapt and install [the example unit](../deploy/essoria-connect.service),
including the actual Node path and HTTPS origin. Start and enable the unit.

## Attachment capacity

`WA_MAX_MEDIA_BYTES` defaults to 5 MiB and can be set to a maximum of 25 MiB.
For a 16 MiB installation set it to `16777216` after testing both upload and
download against the process memory budget. For configured limits above 5 MiB,
Essoria reserves capacity for one file transfer at a time. Another transfer can
receive HTTP 429 with `Retry-After`. Keep the request ID for retries.
Base64 uploads need extra room in the HTTP body. Prefer a reference to an
existing message in the same source when forwarding an attachment.

## Persistence, backups and upgrades

For a planned stop, pause clients and let outstanding sends finish. Use SIGTERM
and wait for a successful exit before taking a final snapshot or starting a
replacement. Essoria flushes accepted WhatsApp events, waits for replies in
flight and keeps the SQLite writer lease until the workers finish. It closes
the transport without logging the phone out. The systemd and Compose definitions
allow 90 seconds because a Meta attachment can take up to 45 seconds to upload
plus 11.5 seconds for the reply. A forced kill can still interrupt pending work.
After an interrupted stop, check message status using the original request IDs
and reconcile missing events before resuming traffic.

The service stores `whatsapp.sqlite`, `oauth.sqlite`, their WAL files,
`master.key` and `admin.token` in its data directory. Credential slots, raw
message records and OAuth records are authenticated encrypted. Message text,
account identities, contacts, chats and receipt indexes are searchable plaintext
inside the private SQLite database. Use full-disk encryption when required. An
attacker who obtains the complete volume and its key files can decrypt it.

For the Linux installation below, run `deploy/backup.py` as root with the
existing passphrase on standard input. The script uses SQLite online backups
of both databases in a private directory on /dev/shm, checks integrity and foreign
keys, and streams the archive to OpenSSL. It verifies that the active release,
service, keys and existing provider settings are present after decryption. It includes committed WAL data via the
snapshot, excludes the live SQLite and sidecar files, and verifies both digests
after decryption. Leave room for both databases plus at least 32 MiB of slack.
Keep configuration and release files unchanged until the receipt is returned.
Each database has a consistent read view. The pair is not a distributed transaction.

For raw volume copies without online backup support, stop the writer first and
include all keys, SQLite and WAL files. Verify recovery in isolation. Do not run two
services against copies of the same paired session. A writer lease fences two
services using the same live SQLite file; it cannot fence separate copied disks.

Upgrade by reviewing the release notes, backing up, checking out the target tag
and rebuilding. Preserve the volume. Do not use `docker compose down -v` for an
upgrade. A stale restored Signal session may be incompatible with its remote
cryptographic state; recovery can require linking a fresh device by QR.

`/health` is a minimal unauthenticated process/writer check. Per-account state and
synchronization information require authentication. An `open` socket does not
prove complete history, message delivery or unlimited future availability.

SQLite is intended for a single server with a local disk. Do not share this
volume across replicas or mount its WAL database on a network filesystem.


## Nueva app y operación comercial

La web y las cuentas de cliente están en `/` y `/app`. El panel de administración `/dashboard` requiere una clave exclusiva del operador. El registro se abre con `ESSORIA_SIGNUP_OPEN=true`. De forma predeterminada permanece cerrado. `ESSORIA_MAX_CUSTOMERS` acepta un límite de registros para instalaciones privadas (25 por defecto). Usa `0` para quitar ese tope. El alta crea un perfil de número vacío. Solo iniciar la vinculación o reservar un plan consume espacio QR.

### Capacidad de los números

Kaizen Core usa `ESSORIA_MAX_CUSTOMERS=0`, `ESSORIA_MAX_QR_SLOTS=40` y `ESSORIA_QR_MIN_FREE_MIB=8192`. Las 40 plazas son un presupuesto inicial para toda la instalación. Una empresa con cinco instancias ocupa cinco plazas. Los perfiles sin actividad ni reservas y los canales oficiales de Meta no las consumen. Consulta las [reglas de reserva](billing.md#reservas-de-números-qr).

- El presupuesto QR y la reserva de disco están desactivados por defecto. Para usar una reserva de disco se exige un presupuesto positivo. Por debajo del mínimo de espacio libre, o si no se puede leer el volumen de datos, se detienen las altas de números que necesiten plazas nuevas. Se mantienen las plazas contratadas y la gestión de la cuenta. El registro avisa de la falta de plazas antes de crear la cuenta.
- Con el presupuesto activo, cada minuto se revisan las vinculaciones. Los QR sin escanear se pausan tras cinco minutos y el usuario puede solicitar otro. Los dispositivos vinculados conservan sus credenciales. Pausar una conexión con acceso vigente sigue ocupando la plaza.
- En **Usuarios** de `/dashboard`, revisa el indicador al llegar a 32 de 40 plazas. Antes de ampliar, mide el uso de memoria, los reinicios y el espacio de las bases y respaldos. Valida carga de consultas e importaciones en una red aislada con datos ficticios. Una simulación de conexiones locales no certifica el máximo de teléfonos reales. Mantén un solo escritor para cada base.

`ESSORIA_COMMERCIAL_READY` es falso por defecto. Los secretos y verificaciones de la marca se describen en [billing.md](billing.md). Con `ESSORIA_MESSAGE_PRICING=true` el plan gratuito se renueva cada mes y las recargas mantienen las vinculaciones aunque se agote el saldo. Al caducar una prueba de la modalidad anterior por instancias se pausan las conexiones y los envíos si no está activada la modalidad por mensajes. La persona puede consultar su estado, revocar agentes, contratar un plan o eliminar su cuenta. El portal de Stripe sigue disponible para gestionar suscripciones existentes aunque se cierren las ventas. Las autorizaciones de agentes respetan la duración elegida durante el consentimiento. Con Purelymail, el alta requiere confirmar el correo. También admite Google y enlaces de acceso de un solo uso. Consulta [Acceso y bandeja empresarial](identidad-y-canales.md). Las consultas de acceso se reciben en /contacto.

En **Soporte** de `/dashboard`, revisa las consultas de `/contacto`, filtra por estado y abre una solicitud para atenderla. El formulario conserva la referencia, el correo y el mensaje en `support_requests`. La bandeja es exclusiva del operador. Almacena el estado en `support_progress` y las respuestas cifradas por separado. Con el correo configurado, revisa el destinatario y confirma el envío manualmente. La aceptación del servidor de correo no garantiza la entrega. Si el resultado queda sin confirmar, revisa el estado en el proveedor antes de volver a contactar a la persona.

### Usuarios en el Dashboard

Abre `/dashboard` e introduce la clave del operador en **Clave de acceso**. La sección **Usuarios** muestra las cuentas registradas de la instalación, incluidas las que no tienen instancias. Busca por nombre, correo o teléfono, filtra por acceso y abre una fila para consultar el detalle. **Actualizar** vuelve a leer la base local de Essoria. La consola muestra el último estado de facturación conciliado y no inicia operaciones con Stripe ni con WhatsApp.

- La prueba comparte solicitudes entre canales. El plan pagado separa las solicitudes QR y las respuestas oficiales de su ciclo. Para propietarios se muestra el consumo QR del mes UTC, incluido el de instancias eliminadas.
- Los números QR pausados pueden seguir vinculados. Un teléfono anterior de una sesión desvinculada no se cuenta como vínculo activo. Los números de WhatsApp Business Platform se identifican por separado, con el último estado guardado.
- La consulta requiere la clave directa de operador. Las sesiones web de cliente, el acceso permanente de propietario de una empresa, las claves de agente y los permisos OAuth no dan acceso al directorio. Las acciones sobre conexiones siguen en **Instancias**.
- Al recargar la misma pestaña, el panel recupera la sesión de operador y la sección abierta. La clave no se guarda en el navegador. La sesión dura hasta ocho horas y termina al cerrar sesión, cambiar la clave o reiniciar el servicio. Usa **Cerrar sesión** al terminar.
- La búsqueda se hace en el navegador. Los filtros, borradores y códigos QR se descartan al recargar.

## Procedimiento de publicación en Kaizen Core

Conserva el inventario, el bundle Git del producto anterior y su recuperación cifrada antes de reemplazarlo. El nuevo servicio tiene usuario, releases y datos propios; no usa los volúmenes PostgreSQL/MinIO del producto de reclutamiento ni las sesiones de Evolution. El túnel propio de Essoria apunta al puerto loopback 4030. No se cambia el origen ni el túnel de Evolution hasta la aceptación de los teléfonos.

1. Ejecuta las pruebas y el audit de dependencias; congela el commit y verifica CI. Construye el Dockerfile fijado a su digest, con red host si el motor dedicado no tiene forwarding.
2. Extrae Node 24, `dist`, `public` y las dependencias del contenedor a un release privado bajo `/opt/essoria-connect/releases/COMMIT`. Comprueba la versión efectiva del binario. El sistema puede conservar su Node global.
3. Instala el usuario dedicado, directorio de estado 0700, claves 0600, EnvironmentFile privado y unidades de `deploy/`. Inicializa una sola vez. No copies credenciales de Signal que sigan activas en otro escritor.
4. En actualizaciones, ejecuta y verifica una copia cifrada en línea. Comprueba la restauración de ambas bases de forma aislada. Detén solo `essoria-connect` al cambiar atómicamente `current`, arranca y comprueba health, revisión, HTML/recursos, OAuth y autenticación MCP tanto local como públicamente. Revisa el estado de cada teléfono tras reiniciar.
5. Conserva el release previo para volver a su código. Una reversión de código no restaura una base ni autoriza dos escritores. Si cambia el esquema, valida la compatibilidad antes de volver.

## Recuperación local y R2

Las publicaciones conservan la copia manual `.tar.enc` con la clave existente del Keychain, resuelta en el proceso local y enviada por la entrada estándar de SSH. La recuperación histórica del producto anterior queda separada. La limpieza local retira los archivos con 28 días cumplidos. Las claves de recuperación deben permanecer fuera del servidor y de Git.

La copia diaria es opcional. Requiere un servidor Linux con systemd, Python 3.12, boto3, age, espacio en `/dev/shm` para ambas bases y el servicio existente `essoria-connect-backup-retention.timer`. No habilites R2 sin autorización del propietario.

1. Prepara un depósito R2 Standard privado y exclusivo, sin dominio público ni URL de desarrollo. Configura vencimiento a los 27 días para todos los objetos. Limita la credencial a lectura y escritura de objetos en ese depósito. Cifra el JSON de conexión (campos `account`, `bucket`, `access`, `secret`) por entrada estándar con `systemd-creds encrypt --with-key=host --name=essoria-r2 - /etc/essoria-recovery/r2.cred`. No lo escribas en texto plano. La protección ligada al host no sustituye cifrar el volumen.
2. Genera la identidad age en el equipo de recuperación y conserva la parte privada en la bóveda del propietario. Guarda en `/etc/essoria-recovery/settings.json` solo `recipient` (clave pública age) y `alert` (correo del operador). El directorio debe pertenecer a root con modo 0700 y los dos archivos con 0600. El aviso utiliza la cuenta de correo configurada de Essoria.
3. Instala juntos `deploy/backup.py`, `deploy/differential.py`, `deploy/restore.py` y `deploy/daily_backup.py` de la misma revisión en `/usr/local/lib/essoria-recovery/` y crea `/var/lib/essoria-connect/maintenance/` como root, modo 0755. Instala `deploy/r2.conf` en `/etc/systemd/system/essoria-connect-backup-retention.service.d/r2.conf`. Ejecuta `systemctl daemon-reload`, verifica el servicio y comprueba el próximo disparo del temporizador existente. Al retirar este complemento y recargar systemd se conserva la limpieza manual.
4. Ejecuta primero `python3 -EsB /usr/local/lib/essoria-recovery/daily_backup.py` como root y verifica la recuperación antes de confiar en el temporizador. Este comando evita ejecutar la limpieza de la unidad durante la prueba. Cada fecha UTC tiene un punto y los reintentos verifican el archivo ya cifrado. Si había una copia diaria del formato anterior en curso, se puede terminar con ese formato.
5. Revisa **Dashboard → Usuarios**. Un fallo del servicio intenta avisar al operador por correo. Una copia con más de 26 horas se muestra vencida al consultar el panel. Si el servidor está apagado no puede enviar correo. Consulta el journal local y verifica permisos, red y capacidad antes de volver a iniciar el servicio.

Se bloquea la carga si el depósito superaría 8 GB, si hay cargas parciales o si el inventario es incompleto. No se eliminan objetos remotos para hacer espacio. La [cuota de R2](https://developers.cloudflare.com/r2/pricing/) se comparte entre los depósitos de la cuenta. Supervisa el consumo conjunto y la expiración efectiva antes de añadir otros usos.

### Qué conservar

- Cada punto `v2/AAAA-MM-DD.tar.gz.age` contiene el código exacto, configuración, claves de la aplicación, proveedores, unidades, mantenimiento y OAuth. Para WhatsApp alterna una instantánea completa con los bloques de 4096 bytes que cambiaron desde la completa del día anterior. Puede haber puntos adicionales con hora UTC para simulacros.
- `v2/software-<huella>.tar.gz.age` conserva Node, dependencias y el túnel, cuando está instalado. Se reutiliza mientras coincidan contenido, rutas, permisos, propietarios y destinatario. Una actualización del código puede reutilizar el software.
- El manifiesto cifrado identifica el software y, para un diferencial, una sola completa. El índice privado local `.pages` permite calcular el siguiente diferencial. Si falta la base local, cambió el paquete de software o el destinatario, falló la validación del índice o falta espacio en memoria para el diferencial, se intenta una completa.
- Se comprueban las bases en línea, la lectura del cifrado y la descarga de cada objeto con su tamaño, SHA-256 y vencimiento. Cuando hace falta extender la vida de una dependencia, R2 copia los mismos bytes sobre la misma clave con la condición del ETag verificado. Se vuelve a descargar y se exige que dure al menos hasta el vencimiento del punto. La fecha de modificación de una base puede cambiar. Elige el día por su nombre.

### Recuperación aislada desde R2

1. Usa un equipo de recuperación aislado con Linux, Python 3.12 actualizado, age y los scripts de esta revisión. Descarga el punto de R2 a un directorio privado. Compara el cifrado con el comprobante de origen cuando esté disponible. Para archivos antiguos bajo `daily/`, descifra el único objeto con age y revisa el tar completo por separado.
2. En v2, consulta los nombres de las dependencias desde el manifiesto. Usa un descriptor privado nuevo para la identidad age de la bóveda en cada comando. El ejemplo usa el descriptor 3 y la variable `PUNTO` con la ruta local al archivo descargado.

   ```sh
   set -o pipefail
   age -d -i /dev/fd/3 "$PUNTO" | tar -xzOf - essoria-recovery.json |
     python3 -c 'import sys,json; m=json.load(sys.stdin); print(*(x["name"]+".tar.gz.age" for x in (m["software"],m["base"]) if x), sep="\n")'
   ```

3. Descarga de `v2/` esos archivos al mismo directorio, conservando sus nombres. Basta con los dos o tres objetos cifrados y la identidad de recuperación. El destino debe ser una ruta nueva en almacenamiento privado con espacio para toda la instalación. Para conservar los identificadores numéricos de usuario y grupo, ejecuta como root en el equipo aislado.

   ```sh
   python3 -EsB deploy/restore.py "$PUNTO" "$DESTINO" <&3
   ```

4. El restaurador reconstruye el árbol y el enlace `current` dentro del destino. Comprueba ambas huellas de base, `integrity_check`, `foreign_key_check` y los archivos requeridos antes de entregar la carpeta. Revisa las cuentas vinculadas, permisos, mensajes, no leídos, estados y operaciones pendientes. No arranques otro escritor ni sobrescribas datos activos.
5. Cada copia cubre los datos confirmados hasta la lectura de cada base. Antes de un corte real, detén el escritor original, conserva los eventos posteriores y concilia las operaciones de resultado incierto. Una sesión antigua puede requerir otro QR. La credencial de R2 ligada al servidor y su clave de host quedan excluidas. En otro host, emite una credencial propia antes de habilitar el servicio. Si perdiste los comprobantes locales del software, usa un nuevo destinatario age para las copias futuras y conserva la identidad anterior hasta retirar sus puntos.
