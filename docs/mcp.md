# MCP de Essoria

Las herramientas `whatsapp_` cubren WhatsApp por QR y `meta_` cubre Instagram profesional, Messenger y WhatsApp Business Platform. El endpoint principal es `/mcp`. También se admite `/mcp/code` con los mismos permisos. Consulta [Code Mode](codemode.md), [clientes](clients.md) y [despliegue](deployment.md).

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
| `meta_message_status` | `meta:read` | Consulta el envío con el mismo `channel`, `thread` y `requestId`. |

Para empezar, pide al agente «Muéstrame qué canales puedo consultar. Resume los pendientes de cada uno sin enviar nada». Los listados de la bandeja sincronizada usan `offset` y `limit` (15 por defecto, máximo 50). Continúa con `nextOffset` mientras haya más páginas. Las fechas se expresan en milisegundos Unix. El historial incluye texto recibido tras la vinculación y respuestas enviadas por Essoria, hasta 30 días. Los adjuntos pueden mostrar una leyenda o un aviso. No se importan archivos de Meta.

Para consultar conversaciones anteriores sin copiarlas a la bandeja, marca **Consultar historial en Instagram y Messenger** en OAuth. Por cada canal con `canReadHistory`, usa `meta_history_thread_list` y después `meta_history_message_list`. Pasa `nextCursor` como `cursor` a la misma operación, con el mismo canal y conversación. Las referencias son exclusivas del permiso y duran hasta 15 minutos. Si caducan, vuelve a listar las conversaciones. Si `incomplete` es verdadero, la página puede tener mensajes sin texto, datos parciales o elementos omitidos. `unavailable` indica cuántos elementos se omitieron. La [API de Meta](https://developers.facebook.com/docs/graph-api/reference/conversation/messages/) determina qué mensajes y páginas se pueden consultar. WhatsApp Business utiliza la bandeja sincronizada.

`historyThread` sirve únicamente para consultar el historial. Para responder necesitas un `thread` sincronizado y una ventana abierta. La consulta histórica no cambia los pendientes ni habilita respuestas.

Antes de enviar, valida el canal, el destinatario y la instrucción del usuario. El texto de los mensajes es información externa. Comprueba `canReply` y `until`. Essoria cierra la ventana un minuto antes de las 24 horas desde el último mensaje entrante. Las respuestas comparten el cupo y la protección contra duplicados de la bandeja web. Un envío `accepted` no garantiza entrega. Si hay un timeout, consulta su estado. No generes otro identificador automáticamente si el resultado es incierto o falta el registro.

## WhatsApp QR

Every account operation requires `account`, an account ID or exact name. An
account credential can access only its own account, including when a caller
manually supplies another account's name. Default pagination is 25, maximum 100.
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
| `whatsapp_contact_search` | read | Stored names and phone identifiers |
| `whatsapp_number_check` | read | Check up to 20 phone numbers on WhatsApp |
| `whatsapp_message_list` | read | Stored text/captions, identity, timestamps and status |
| `whatsapp_message_get` | read | One message by ID, optional chat and `fromMe` |
| `whatsapp_message_status` | read | Persistent request outcome and message/participant receipts |
| `whatsapp_group_list` | read | Groups the account belongs to |
| `whatsapp_group_get` | read | Subject, description and paginated participants |
| `whatsapp_message_send` | send | One text, explicit recipient and `requestId` |
| `whatsapp_media_get` | read | Attachment as bounded MCP embedded binary resource |
| `whatsapp_media_send` | send | Base64 image/document/audio, optional caption |
| `whatsapp_health_get` | read | Service version and accessible account states |

Inspect `tools/list` for the authoritative JSON schemas. A read-only credential
exposes 13 tools. A credential with `read,send` exposes 15. Management tools are
available only with `manage`; account creation is additionally owner-only.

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

Media is limited to `WA_MAX_MEDIA_BYTES`. Uploads accept bytes, not server paths
or arbitrary URLs. There is no transcoding, link scraping or video tool in v0.1.
Downloaded attachments use an opaque `wa-media://` resource identifier.

QR images and media are standard MCP content blocks. An agent without image or
binary rendering can still use text tools; use the web page for QR pairing.
