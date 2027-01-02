# Diagnóstico de errores de Essoria

## Alcance

En Sentry y en Error Tracking de PostHog abre el proyecto Essoria y filtra por `environment=production` y `signal=runtime`. La etiqueta `section` identifica el área y `surface` separa navegador y servidor. La referencia aleatoria del incidente coincide en ambos servicios, con guiones en PostHog y sin ellos en Sentry. Una referencia identifica un incidente y no permite seguir a un usuario.

Para investigar un fallo, abre la revisión de Git indicada en `build` y consulta la línea y la columna del archivo. El servidor resuelve localmente las posiciones de TypeScript con los mapas generados por el compilador. Si falta el mapa se conserva la ubicación en `dist/`. La web utiliza archivos originales sin minificar. En una caída, se conserva como máximo un informe validado en `pending-fault.json` dentro del directorio privado de datos para despacharlo en el arranque siguiente. Una terminación forzosa del sistema puede impedir el informe.

El navegador envía al mismo origen un tipo y una ubicación de código predefinidos. Las aplicaciones de terceros, credenciales, mensajes de error originales, contenidos de formularios, conversaciones, teléfonos, nombres, cookies, títulos de página y direcciones web quedan fuera de los informes. Los SDK solo se ejecutan en el servidor. Los informes de errores no crean perfiles de personas. Las grabaciones de sesión y las trazas de actividad están desactivadas.

## Actividad en PostHog

En Analytics filtra por `environment=production` y `release`. En Logs filtra por servicio `essoria`. El cuerpo tiene la forma `essoria_connection.interrupted`. La propiedad `reference` relaciona un evento y su registro, es aleatoria y cambia en cada operación. Una misma acción puede producir varios eventos `essoria_*`. Estos eventos cuentan operaciones y no identifican personas.

| Eventos con prefijo `essoria_`                    | Qué se registra                                                                                       |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `service`, `connection`, `alert`                  | Inicio y parada, interrupción, recuperación, tiempo de corte, pérdida de sesión y resultado del aviso |
| `profile`, `history`, `webhook`                   | Canal, disponibilidad de foto, cantidades y resultados parciales o rechazados                         |
| `tool`, `search`                                  | Herramienta o tipo de búsqueda, duración, tamaño, cantidad y resultado                                |
| `message`, `media`, `receipt`                     | Operación, tipo de adjunto, tamaño, aceptación, incertidumbre y recibos                               |
| `account`, `consent`, `agent`, `theme`, `billing` | Acciones y resultados de ajustes y conexiones                                                         |
| `guide`                                          | Guía en español o inglés, categoría de origen y apertura o paso al formulario                         |

Para revisar la búsqueda orgánica, filtra por `essoria_guide` con `outcome=ok` y agrupa por `guide` y `discovery`. Las rutas `/guias` y `/en/guides` distinguen el idioma del contenido. Las categorías `github`, `glama` y `chatgpt` indican cómo se llegó a la guía cuando se dispone de esa señal. Una visita desde un directorio no prueba que un asistente haya recomendado la página. `requested` registra una visita al formulario desde la guía. Este dato no confirma que se haya creado una cuenta.

### Llamadas MCP

En **MCP Analytics → Activity** busca `$mcp_tool_call` de `essoria` o `essoria-codemode`. El puente stdio usa el mismo servidor HTTP. El evento incluye herramienta, versión, duración, resultado y, si está disponible, la revisión del servidor. No guarda argumentos, respuestas ni texto de errores.

Con una clave o autorización OAuth vinculada a un cliente, `distinct_id` coincide con `customers.id` (el campo `user.id` de `/api/app/me`) en todas sus conexiones. El correo y el nombre se consultan en `person.properties.email` y `person.properties.name`. La clave global del operador y las conexiones sin cliente conservan un identificador de sesión sin crear un perfil. Las llamadas anónimas anteriores no se reasignan.

El [SDK MCP](https://posthog.com/docs/mcp-analytics/identifying-users) actualiza el perfil con `$set`. Para que PostHog marque `persons.is_identified=1`, Essoria envía también `$identify` con el mismo ID de cliente y la primera sesión generada por el servidor como `$anon_distinct_id`. La tabla `mcp_identifications` conserva esa sesión para reintentos y la borra al confirmar el envío. Se conserva la fila del cliente para evitar vincular sesiones adicionales. Comprueba que la llamada y las posteriores comparten un único `person_id`. Dos identificadores pueden apuntar al mismo perfil.

Con permiso de lectura, llama a `whatsapp_health_get` con `{"context":"troubleshoot connection"}`. Deben aparecer esa categoría y `$mcp_intent_source=context_parameter`. Omite `context` o déjalo en blanco. Deben aparecer `$mcp_intent=verify integration` y `$mcp_intent_source=inferred`. La [intención de respaldo](https://posthog.com/docs/mcp-analytics/intent) se deduce exclusivamente del nombre de la herramienta. Se descarta el texto libre que no coincide con la lista permitida.

### Interrupciones de WhatsApp por QR

En PostHog busca el evento `essoria_connection`. En Logs de PostHog y Sentry busca `essoria_connection.interrupted` y `essoria_connection.recovered`. El mismo cambio comparte una referencia aleatoria en los dos destinos. Una interrupción y su recuperación tienen referencias distintas. Cada recuperación incluye `duration_ms` con el tiempo del corte. Cada interrupción indica, si se conoce, el tiempo que llevaba abierta la conexión en `uptime_ms`. Filtra por `channel=qr` para separar los teléfonos de los canales oficiales.

Un cierre por falta de confirmación distingue `status_ack`, `message_ack`, `receipt_ack` y `other_ack`. La categoría se obtiene del cierre comunicado por WhatsApp, sin copiar el mensaje, el Estado ni sus identificadores. `backlog_drained` indica que WhatsApp terminó de entregar las notificaciones pendientes de esa conexión. El historial de chats y la entrega de un envío se verifican por separado.

Essoria cuenta los cortes por línea durante dos horas en `interruptions_2h` (hasta 20). Tres cortes en ese plazo permiten detectar dos intervalos consecutivos de 50 minutos. Se excluyen las pausas, los reinicios que pide el protocolo y los reintentos de una misma interrupción. Al detectar la repetición se marca `repeated` y se informa de `WhatsAppReconnectLoop` como advertencia en Sentry y en Error Tracking de PostHog, como máximo una vez por línea cada dos horas. El operador puede usar `connection_reference` para localizar el registro del corte y comprobar el motivo, la duración de la conexión y si siguieron llegando mensajes. Solo una sesión que exige volver a vincular activa un aviso al titular.

El esquema cerrado de `src/operations.ts` excluye consultas, conversaciones, contenido binario, nombres de archivo, identificadores de personas o cuentas, enlaces y credenciales. El navegador solo envía categorías al propio servicio. Cada destino tiene límites de cola y tasa. Los registros pueden perderse si hay saturación, fallo de red o parada abrupta. Para confirmar un envío consulta su estado en Essoria. Una solicitud aceptada no demuestra entrega.

## Configuración

Ambos destinos son opcionales. Usa el gestor de credenciales de la instalación o `providers/monitoring.json` dentro del directorio de datos con propietario del servicio y modo `0600`. Las propiedades admitidas son `sentryDsn`, `posthogKey` y `posthogHost`. El host de ingesta debe corresponder a la región del proyecto. El archivo tiene prioridad sobre las variables `SENTRY_DSN`, `POSTHOG_PROJECT_TOKEN` y `POSTHOG_HOST`. El archivo `posthog.json` del repositorio solo indica el proyecto para las herramientas de administración.

El sistema agrupa fallos repetidos durante dos minutos, admite hasta seis ubicaciones por página y limita cada origen de errores (web y servidor) a 16 informes por hora y 48 por día UTC mientras el proceso está activo. Una interrupción del destino o el límite de envío pueden reducir el recuento. Evita utilizar estos eventos para estimar clientes afectados o facturación.

## Verificación

Ejecuta `npm test` antes de publicar. Las pruebas inspeccionan los envíos reales de ambos SDK mediante transportes locales, prueban el rechazo de datos ajenos al esquema y simulan una caída en un subproceso. Después de publicar, comprueba la revisión de `/health`, confirma que se carga el script propio de diagnóstico y contrasta una operación real con Analytics y Logs por referencia. Las pruebas de fallos se realizan con transportes locales o en un entorno de prueba separado.
