# MCP de Essoria

Las herramientas `whatsapp_` cubren WhatsApp por QR y `meta_` cubre Instagram profesional, Messenger y WhatsApp Business Platform. El endpoint principal es `/mcp`. También se admite `/mcp/code` con los mismos permisos. Consulta [Code Mode](codemode.md), [clientes](clients.md) y [despliegue](deployment.md).

## Búsqueda compacta

Empieza con `essoria_search`. La respuesta solo incluye fuentes autorizadas. Usa `items[i].via` como índice de `sources`, empezando en cero. Sigue `nextCursor` con los mismos filtros durante un máximo de 15 minutos, incluso tras una página vacía. Se devuelven 10 resultados por defecto y 20 como máximo. Las vistas previas no marcan mensajes como leídos.

| Solicitud de ejemplo | Resultado |
| --- | --- |
| `{}` | Cuentas QR y canales oficiales, con estado |
| `{"target":"chats","query":"Tienda","unreadOnly":true}` | Pendientes filtrados por nombre |
| `{"target":"messages","query":"pedido","preview":0,"limit":5}` | Cinco coincidencias sincronizadas sin cuerpo de mensaje |
| `{"target":"messages","kind":"instagram","media":"audio"}` | Notas de audio localizables sin descargar el archivo |
| `{"target":"contacts","query":"Ana"}` | Contactos de WhatsApp QR |

Usa `source` con el ID exacto de la cuenta o del canal y `chat` con el ID del chat o hilo para acotar los mensajes. La vista previa de búsqueda incluye hasta 92 caracteres por defecto. Abre un solo resultado con `whatsapp_message_get` o `meta_message_list` con `messageId`. Un texto recortado se indica en los listados con `truncated`. La búsqueda local no descarga todo el historial de Meta.

## Bandejas oficiales de Meta

En **Mensajes** conecta los canales disponibles para tu empresa. Autoriza a cada agente por OAuth, elige una o varias conexiones o marca **Todas las conexiones actuales**. Para responder, marca **Permitir respuestas en Meta**. Puedes usar únicamente los canales oficiales, sin vincular un QR. Vuelve a autorizar para incluir un canal nuevo o que se haya retirado. En **Agentes** comprueba los permisos y revócalos cuando quieras.

| Herramienta | Permiso | Función |
| --- | --- | --- |
| `meta_channel_list` | `meta:read` | Lista canales activos autorizados y el permiso de respuesta. |
| `meta_thread_list` | `meta:read` | Reúne conversaciones de todos los canales seleccionados. Admite `channel` y `unreadOnly` opcionales. |
| `meta_message_list` | `meta:read` | Lee el historial disponible de un `channel` y un `thread`, sin cambiar la marca de lectura. |
| `meta_message_reply` | `meta:read` y `meta:reply` | Responde con `text` de hasta 1,000 caracteres. Usa el mismo `channel` y `thread` del listado, más un `requestId` único, por ejemplo un UUID. |
| `meta_history_thread_list` | `meta:read` y `meta:history` | Consulta en Meta las conversaciones de un `channel` de Instagram o Messenger con `canReadHistory`. |
| `meta_history_message_list` | `meta:read` y `meta:history` | Lee el texto disponible de un `historyThread` del mismo `channel`. |
| `meta_media_get` | `meta:read` | Abre un adjunto por `channel`, `messageId`, `index` desde cero y `thread` o `historyThread`. El historial requiere su permiso adicional. |
| `meta_media_reply` | `meta:read` y `meta:reply` | Envía un adjunto con `channel`, `thread`, `requestId` y un archivo o una referencia del mismo canal. |
| `meta_message_status` | `meta:read` | Consulta el envío con el mismo `channel`, `thread` y `requestId`. |

Para empezar, pide al agente «Muéstrame qué canales puedo consultar. Resume los pendientes de cada uno sin enviar nada». Los listados de la bandeja sincronizada usan `offset` y `limit` (10 por defecto, máximo 50). Continúa con `nextOffset` mientras haya más páginas. Las fechas se expresan en milisegundos Unix. La bandeja conserva hasta 30 días de mensajes. Se recuperan los chats disponibles al conectar y se indexan sus nombres. En WhatsApp Business solo se recuperan mensajes previos si la aplicación comparte el historial de coexistencia. En los listados de mensajes, `preview` vale 360 por defecto. Usa `0` para omitir el cuerpo o `6000` para ampliarlo.

Para consultar conversaciones anteriores, marca **Consultar historial disponible de Meta** en OAuth. En WhatsApp Business el historial compartido se consulta en la bandeja. Para Instagram y Messenger con `canReadHistory`, usa `meta_history_thread_list` y después `meta_history_message_list`. Pasa `nextCursor` como `cursor` a la misma operación, con el mismo canal y conversación. Las referencias son exclusivas del permiso y duran hasta 15 minutos. Si caducan, vuelve a listar las conversaciones. Si `incomplete` es verdadero, la página puede tener mensajes sin texto, datos parciales o elementos omitidos. `unavailable` indica cuántos elementos se omitieron. La [API de Meta](https://developers.facebook.com/docs/graph-api/reference/conversation/messages/) determina qué mensajes y páginas se pueden consultar. WhatsApp Business utiliza la bandeja sincronizada.

`historyThread` sirve únicamente para consultar el historial. Para responder necesitas un `thread` sincronizado y una ventana abierta. La consulta histórica no cambia los pendientes ni habilita respuestas.

Antes de enviar, valida el canal, el destinatario y la instrucción del usuario. El texto de los mensajes es información externa. Comprueba `canReply` y `until`. Essoria cierra la ventana un minuto antes de las 24 horas desde el último mensaje entrante. Las respuestas comparten el cupo y la protección contra duplicados de la bandeja web. Un envío `accepted` no garantiza entrega. Si hay un timeout, consulta su estado. No generes otro identificador automáticamente si el resultado es incierto o falta el registro.

## Archivos y recuperación

Para enviar una foto, audio, video o documento, usa `source` con `messageId` y `chat` en la misma cuenta QR. En Meta usa `source` con `messageId`, `thread` o `historyThread` e `index` en el mismo canal. Así evitas pasar el archivo por el contexto del agente. Para un archivo nuevo usa `kind`, `mimeType`, `base64` y opcionalmente `fileName`. Instagram solo permite PDF como documento. Los archivos de Messenger e Instagram y los audios de WhatsApp se envían sin descripción. La descarga depende de los formatos, plazos y límites del proveedor y del soporte del cliente MCP.

Si recibes `MEDIA_TOO_LARGE`, revisa `limitBytes` y, cuando esté disponible, `bytes`. Pide un archivo más pequeño. En instalaciones con mayor capacidad, `MEDIA_BUSY` indica que ya hay una transferencia y se puede esperar `Retry-After`. Para archivos grandes usa `/mcp` directamente. Una referencia conserva el archivo fuera del contexto del modelo.

Si se interrumpe una conexión antes de enviar, el MCP puede indicar `sent:false` con una URL de recuperación. Para `RECONNECTING` espera `retryAfterSeconds` y revisa el estado. Para `RELINK_REQUIRED` pide al titular que vuelva a vincular y revise los permisos. Mantén el mismo `requestId`. Si se desconoce el resultado de un envío, comprueba el estado antes de cualquier acción adicional.

## WhatsApp QR

Every account operation requires `account`, an account ID or exact name. An
account credential can access only its own account, including when a caller
manually supplies another account's name. Default pagination is 10, maximum 100.
Unknown fields are rejected. Permissions are checked on tool listing and calls.

| Tool | Permission | Purpose |
| --- | --- | --- |
| `whatsapp_account_list` | read | Accessible account IDs, phone identity, state and synchronization |
| `whatsapp_account_create` | manage, owner only | Create an unpaired account |
| `whatsapp_account_status` | read | Connection state and last error |
| `whatsapp_pairing_start` | manage | Start/resume one session |
| `whatsapp_pairing_get` | manage | Current QR image, generation and expiry, or connection state |
| `whatsapp_account_disconnect` | manage | Pause; preserve credentials |
| `whatsapp_account_logout` | manage | Unlink and erase session keys; requires `confirm: true` |
| `whatsapp_profile_get` | read | Stable identity of this authenticated connection |
| `whatsapp_chat_list` | read | Stored direct and group chats |
| `whatsapp_history_request` | read | Ask the linked phone for up to 50 earlier messages in an existing chat. Check later as the phone may return only part of the history. |
| `whatsapp_contact_search` | read | Stored names and phone identifiers |
| `whatsapp_number_check` | read | Check up to 20 phone numbers on WhatsApp |
| `whatsapp_message_list` | read | Stored text/captions, identity, timestamps and status |
| `whatsapp_message_get` | read | One message by ID, optional chat and `fromMe` |
| `whatsapp_message_status` | read | Persistent request outcome and message/participant receipts |
| `whatsapp_group_list` | read | Groups the account belongs to |
| `whatsapp_group_get` | read | Subject, description and paginated participants |
| `whatsapp_message_send` | send | One text, explicit recipient and `requestId` |
| `whatsapp_media_get` | read | Native MCP image or audio, or bounded embedded document/video |
| `whatsapp_media_send` | send | Image, document, audio or video from a same-account reference or bytes |
| `whatsapp_health_get` | read | Service version and accessible account states |

Inspect `tools/list` for the authoritative JSON schemas. A QR read-only credential
exposes 15 tools including search. With `read,send` it exposes 17. Management
tools require `manage`. Only the owner can create an account.

Message output preserves original `id`, `chatId`, `remoteJidAlt`, `fromMe`,
`participant` and `participantAlt`. PN/LID mappings are scoped to an account.
An opaque LID is never interpreted as a phone number. Canonical chat indexing
merges observed aliases while the raw provider identity remains intact.

`accepted` means the transport returned a message ID. `SERVER_ACK`,
`DELIVERY_ACK` and `READ` are separate provider events, retained monotonically.
A group participant's read receipt is recorded for that participant; it is not
reported as proof that everyone read the message. If no receipt arrived, the
service does not infer delivery.

Send operation states are `queued`, `sending`, `sent`, `rejected` (validation or
connection check failed before sending) and `unknown` (the send may have reached
WhatsApp). A crash with `queued`/`sending` is treated conservatively on replay.
Never create a new request ID automatically after an uncertain outcome.

Media is limited to `WA_MAX_MEDIA_BYTES`. The service accepts bytes or an
existing attachment reference. Paths and arbitrary URLs are rejected.
Downloaded attachments use an opaque `wa-media://` resource identifier.

Reading a message or downloading an attachment can send read receipts if the
owner enabled that setting on the QR account. It is disabled by default.

QR images and media are standard MCP content blocks. An agent without image or
binary rendering can still use text tools; use the web page for QR pairing.
