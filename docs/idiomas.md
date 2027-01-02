# Español e inglés en Essoria

El español es el idioma inicial. El selector ES/EN guarda la elección durante un año en la cookie `essoria_locale`. Las rutas públicas inglesas eligen inglés aunque la cookie anterior indique español. El selector de regreso usa `?lang=es` para que una preferencia anterior no reenvíe al visitante al inglés. No se infiere el idioma a partir de la ubicación, del navegador ni de los mensajes.

## Inventario

| Superficie | Rutas en español | Rutas en inglés |
| --- | --- | --- |
| Inicio, producto e integraciones | `/`, `/producto`, `/integraciones` | `/en/`, `/en/product`, `/en/integrations` |
| Agentes, precios y documentación | `/agentes`, `/precios`, `/docs` | `/en/agents`, `/en/pricing`, `/en/docs` |
| Guías | `/guias` y seis artículos | `/en/guides` y seis artículos sobre ChatGPT, Claude, Codex, búsqueda, dos números y QR o API |
| Ayuda y disponibilidad | `/contacto`, `/solicitar-acceso`, `/estado` | `/en/contact`, `/en/request-access`, `/en/status` |
| Políticas | `/seguridad`, `/privacidad`, `/terminos`, `/eliminacion-de-datos` | `/en/security`, `/en/privacy`, `/en/terms`, `/en/data-deletion` |
| Perfiles y campañas | `/linktree`, `/invitacion` | `/en/linktree`, `/en/invitation` |
| Alta y acceso | `/registro`, `/entrar`, `/alta-google`, `/confirmar`, `/acceso` | `/en/sign-up`, `/en/sign-in`, `/en/google-sign-up`, `/en/confirm`, `/en/access` |
| Contraseña | `/recuperar`, `/restablecer` | `/en/forgot-password`, `/en/reset-password` |

El [mapa de rutas](../src/locale.ts) también incluye `/en/llms.txt` y el acceso directo `/en/meta-access`. Este último conduce a Conexiones. Las solicitudes de canales se hacen dentro de la cuenta. El formulario público de acceso anticipado es para el registro de Essoria.

Las 21 parejas públicas tienen canonical propio y enlaces recíprocos `es`, `en` y `x-default` en el HTML y en `/sitemap.xml`. Los parámetros de campaña quedan fuera de esas direcciones. Invitaciones, autenticación y espacios privados no se incluyen en el mapa. Se localizaron también las descripciones, la tarjeta social, los datos estructurados y la página de error 404. La medición de guías conserva los identificadores de evento y la lista de guías permitidas. Solo cuenta respuestas finales 200. El resultado `requested` indica que se abrió el formulario.

## Rutas compartidas

- `/app` y `/app/conexiones` cubren la bienvenida, las instancias, el QR, el historial, las alertas y la reconexión. `/app/canales` y `/app/whatsapp` cubren las conexiones y el registro integrado de Meta.
- `/app/mensajes` incluye conversaciones, búsqueda, adjuntos, plantillas, estados de entrega, errores y bandejas vacías. El cambio de idioma espera si hay un envío en curso y pide confirmación antes de descartar borradores.
- `/app/agentes`, `/authorize` y `/oauth/choose` cubren las guías de cliente, permisos, vigencia, revocación, errores y retorno al agente. La lectura y los envíos se autorizan por separado. Cambiar de idioma no concede permisos.
- `/app/cuenta` cubre perfil, contraseña, Google, avisos, apariencia, saldo, recargas, planes anteriores y eliminación. `/app/facturacion` conserva la redirección anterior.
- `/dashboard` cubre el acceso del operador, usuarios, consumo, filtros, instancias, solicitudes y revisión de respuestas. El comprobante de eliminación de Meta conserva su ruta y funciona sin scripts.
- Los 14 correos existentes incluyen verificación, acceso por enlace, recuperación, bienvenida, inicio de sesión, contraseña cambiada, vinculación y desvinculación de Google, reconexiones de QR y Meta y cuatro avisos de saldo. Se localizan asunto, HTML, texto plano, fechas y destino. El asunto de soporte sigue el idioma del ticket y el cuerpo escrito por el operador se conserva.

## Contrato de idioma y datos

- `locale(value)` devuelve `en` solo para el valor exacto `en`. `customerLocale(db, customerId)` consulta la cuenta por ID y devuelve `es` si no existe. Para integrar después un consumidor con la firma `setupLanguage(customerId)`, el adaptador es `id => customerLocale(store.db, id)`. Los nuevos recordatorios de 24 y 72 horas quedan en la rama de activación.
- La preferencia de la cuenta se guarda al crearla, al entrar con preferencia explícita y al cambiar de idioma desde el espacio autenticado. `POST /api/app/locale` requiere sesión y origen válido. Solo acepta `{"locale":"es"}` o `{"locale":"en"}` para la cuenta de la sesión. Sin cookie se recupera el idioma guardado al entrar.
- `Letter.locale` es opcional para leer colas anteriores. `Outbox.enqueue` conserva sus primeros cinco argumentos y permite un sexto para elegir el idioma antes de que exista la cuenta. El idioma queda fijado al encolar.
- La inicialización añade `locale` con valor inicial `es` a `customers`, `message_orders` y `billing_attempts`. Cada intento conserva su idioma al reintentar una operación incierta. `support_locales` identifica los tickets en inglés y se elimina con la solicitud.
- Los parámetros de invitación y de Linktree se validan por separado. Facebook de grupos conserva `essoria-grupos` y el perfil de Facebook conserva `essoria-facebook`. Una cuenta nueva verificada con invitación válida recibe una sola vez 1,000 créditos sin caducidad. El alta estándar tiene 50 envíos mensuales. Las dos asignaciones no se acumulan. Las recargas son de pago único y requieren una acción explícita.
- Los textos de conversaciones, nombres, archivos, plantillas del negocio, identificadores, eventos y respuestas de agentes se conservan. Si Meta no proporciona un nombre de página o de perfil, se usa la marca Facebook o Instagram. Los indicadores internos distinguen las etiquetas que genera Essoria del texto de una persona. Un registro histórico de Meta sin esa marca se muestra tal como quedó guardado, aunque parezca una etiqueta en español.

## Comprobación local

Con Node 24 o superior, ejecutar `npm ci`, `npm test`, `npm run check` y `npm run audit:runtime`. Las pruebas de idioma están en [locale](../test/locale.test.mjs), [cuentas](../test/accounts.test.mjs), [portal](../test/portal.test.mjs), [medición](../test/monitoring.test.mjs), [créditos](../test/credits.test.mjs), [soporte](../test/support.test.mjs), [QR](../test/qr-inbox.test.mjs), [Meta](../test/meta-threads.test.mjs) y [comprobantes](../test/meta.test.mjs).

La demostración usa conversaciones y una grabación ficticias. Las pruebas locales no acreditan publicación de Meta, indexación efectiva, entrega de correo, historial completo de un teléfono ni aceptación de pagos. Los diálogos del navegador y las páginas externas de Google, Meta, Stripe y los agentes dependen de cada proveedor.
