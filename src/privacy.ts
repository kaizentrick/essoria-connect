import { setupCopy } from "./setup-mail.js";

export const metaAgentAccess =
  "Por defecto, tus agentes no tienen acceso a esta bandeja. Si eliges canales en la autorización de un agente, su proveedor podrá recibir el texto y los archivos que solicite, nombres visibles, identificadores de conversación, fechas, canales y estados para atender tus conversaciones. Las credenciales de Meta se quedan en Essoria. Responder requiere un permiso adicional.";

export const metaHistoryAccess =
  "Con un permiso independiente, el agente puede consultar en Instagram y Messenger mensajes disponibles en Meta, incluso anteriores a la conexión o de más de 30 días. Essoria consulta el contenido anterior a la vinculación directamente en Meta. Las referencias temporales para recorrerlo vencen en un máximo de 15 minutos. En WhatsApp Business, el permiso incluye el historial que la aplicación haya compartido con Essoria, si está disponible.";

export const privacy = {
  updated: "2027-01-02",
  title: "Aviso de privacidad",
  description:
    "Cómo utilizamos, protegemos y eliminamos tus datos de Essoria, Google y los canales de Meta.",
  body: ({
    setupHelp,
  }: {
    setupHelp?: boolean;
  }) => `<div class="document-opening"><h1>Privacidad en Essoria.</h1>
  <p>Versión del 2 de enero de 2027 · México</p></div>
  <article class="reading-copy">
    <h2>Quién es responsable</h2>
    <p>KaizenTrick, S.A.P.I. de C.V., con domicilio en Blvd. Palmas Hills 1, Villa de las Palmas, C.P. 52787, Naucalpan de Juárez, Estado de México, México, es responsable de Essoria. Puedes <a href="/contacto">contactarnos aquí</a> o escribir a <a href="mailto:contacto@kaizentrick.com">contacto@kaizentrick.com</a>.</p>
    <h2>Cuenta y acceso</h2>
    <p>Usamos tu nombre, correo, registros de sesión y, si tienes contraseña, su huella protegida, para abrir y proteger tu espacio. Purelymail entrega confirmaciones, avisos de acceso y saldo, y enlaces de recuperación. Estos enlaces caducan en 15 minutos y solo pueden utilizarse una vez.</p>
    ${setupHelp ? `<p>${setupCopy.es.privacy}</p>` : ""}
    <p>Si te registras con una invitación, guardamos el código de la marca junto a tu cuenta para aplicar la promoción y saber qué enlace utilizaste. Usar el enlace no da a la marca acceso a tu cuenta ni a tus conversaciones.</p>
    <p>Si eliges Google, recibimos un identificador de cuenta y tu correo verificado para autenticarte o vincular tu cuenta con tu autorización. No pedimos acceso a tus mensajes de Gmail, Drive ni contactos. Respetamos la <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener">política de datos de Google</a>, incluidos sus requisitos de uso limitado. Puedes desvincular Google en Mi cuenta y <a href="https://myaccount.google.com/connections" rel="noopener">retirar el acceso en Google</a>.</p>
    <h2>Soporte</h2>
    <p>Si nos escribes por el formulario, guardamos tu correo, consulta, folio, fechas, estado y las respuestas del equipo para atender tu solicitud y darle seguimiento. Solo el operador puede consultar la bandeja. Las respuestas se envían a la dirección que indicaste mediante Purelymail. Verificamos tu identidad antes de tratar datos privados de una cuenta. Puedes solicitar la eliminación de tu consulta con el folio.</p>
    <p>Si solicitas acceso temprano a los canales de Meta, usaremos tu correo para evaluar tu solicitud y contactarte sobre la prueba privada. La solicitud no da acceso a tus cuentas de Meta.</p>
    <h2>Pagos y uso del plan</h2>
    <p>Al iniciar una compra enviamos a <a href="https://stripe.com/mx/privacy">Stripe</a> tu nombre, correo, una referencia interna y los datos del paquete. Los pagos y los cambios de suscripción se confirman en Stripe. Essoria conserva referencias de cliente, pedidos e intentos de pago, importes, fechas, estado y saldo. Para las suscripciones también conserva la cantidad de instancias, fechas del período y constancias de aceptación anteriores, si las hay. No recibimos el número completo de la tarjeta ni su código de seguridad. Los registros que deban conservarse por obligaciones fiscales o para resolver disputas pueden subsistir al cierre de la cuenta.</p>
    <p>Para evitar duplicados y aplicar los límites guardamos los identificadores de solicitudes, fechas y contadores. El control de frecuencia del QR usa un identificador protegido del número y la hora de las solicitudes. No enviamos mensajes, contactos ni datos de vinculación a Stripe.</p>
    <h2>Mensajes de negocio en Meta</h2>
    <p>Si habilitas la bandeja de Messenger, Instagram profesional o WhatsApp Business Platform, recibimos identificadores de autorización, nombres de negocios, páginas, cuentas y números que elijas, sus credenciales de acceso y las plantillas de WhatsApp que consultes o crees. Los usamos para mostrar tus activos, conectar los elegidos y gestionar su suscripción a mensajes.</p>
    <p>Al conectar y actualizar un canal obtenemos el nombre y, si existe, la foto del perfil. Para encontrar chats anteriores de Instagram y Messenger mantenemos un índice con referencias internas y fechas. Ciframos los nombres y los identificadores del proveedor. El índice se renueva mientras esté vinculado el canal y sus entradas vencen en 30 días. Los mensajes anteriores de esas dos redes se consultan bajo demanda.</p>
    <p>Para que puedas atender y responder las conversaciones, procesamos el identificador del remitente, el número o nombre si se incluye, el texto, las referencias de archivos, el canal, la hora y el estado de entrega que recibimos. La bandeja conserva mensajes y referencias hasta 30 días desde el envío, incluido el historial que WhatsApp Business comparta al vincular la aplicación. Para mostrar o enviar fotos, videos, audios y documentos, transferimos los archivos solicitados entre el canal y el cliente autorizado. Si eliges desconectar manualmente el canal, eliminamos sus datos de la base activa. Al volver al plan gratis se desactivan los canales adicionales. Sus mensajes ya sincronizados se conservan para consulta hasta el límite habitual de 30 días desde su envío. Essoria no usa esos mensajes para entrenar modelos, publicidad, perfiles comerciales o reventa.</p>
    <p>${metaAgentAccess}</p>
    <p>${metaHistoryAccess}</p>
    <p>Elige un proveedor y una configuración adecuados para el tratamiento de esos datos. Consulta sus políticas de conservación y uso. Puedes retirar el acceso en <a href="/app/agentes">Agentes</a>. La revocación impide nuevas consultas y respuestas, pero los datos ya recibidos por el proveedor están sujetos a sus condiciones de eliminación.</p>
    <h2>Dispositivos por QR y agentes</h2>
    <p>La vinculación opcional por QR usa WhatsApp Web mediante un servicio no oficial. Con tu autorización conservamos credenciales del dispositivo, contactos, chats, mensajes sincronizados, referencias a archivos y recibos para mantener la conexión y ejecutar solicitudes. Los permisos de cada agente se limitan a las instancias que elijas. El proveedor de un agente que conectes podrá procesar el contenido solicitado según sus propias condiciones. Puedes revocar ese permiso en Agentes.</p>
    <p>No solicitamos datos personales sensibles. Los mensajes pueden contener información privada de otras personas. Conecta solo activos para los que estés autorizado y evita incluir datos sensibles en las consultas y solicitudes de soporte.</p>
    <h2>Protección y proveedores</h2>
    <p>Alojamos Essoria en un servidor propio de KaizenTrick. Cloudflare procesa el tráfico HTTPS para entregar y proteger el servicio. Para recuperar el servicio ante una falla del servidor, también podemos guardar copias cifradas en un depósito privado de Cloudflare R2. La clave para abrirlas se conserva por separado. Google y Meta intervienen en las conexiones que eliges. Los proveedores pueden tratar datos fuera de México. No vendemos información personal ni enviamos publicidad a partir de estos datos.</p>
    <p>Las credenciales de canales, la bandeja de Meta, los enlaces temporales y las copias de recuperación se cifran. En el sistema QR, los registros originales están cifrados y el texto de búsqueda y sus índices se almacenan en la base sin cifrado de campo. Ante solicitudes de autoridades verificamos la legalidad, impugnamos peticiones ilegales, limitamos cualquier entrega a lo indispensable y documentamos la decisión.</p>
    <h2>Avisos y diagnóstico</h2>
    <p>En las guías públicas contamos aperturas y pasos al formulario de registro o de acceso anticipado. Si el navegador indica el origen, lo clasificamos como buscador, asistente conocido, enlace interno u otro. Solo enviamos a PostHog la categoría y la guía, sin direcciones de origen, términos de búsqueda, cookies ni identificadores de visitante.</p>
    <p>Guardamos en tu cuenta las interrupciones y recuperaciones recientes durante 30 días y los incidentes abiertos mientras sigan activos. Si hace falta volver a vincular un canal, verás un aviso en Essoria. Puedes activar o desactivar el aviso por correo en <a href="/app/cuenta#avisos">Mi cuenta</a>.</p>
    <p>Enviamos a PostHog registros técnicos de funcionamiento, como el tipo de canal, operación, resultado, duración, cantidades y tamaño de la respuesta. Medimos también el uso de las herramientas y del selector de tema. Al activar créditos de bienvenida registramos el origen de la invitación, sin enviar el enlace ni el correo. En Sentry y PostHog registramos los cambios de conexión, el motivo técnico de los cortes, su frecuencia y el tiempo de recuperación. Cada cambio lleva una referencia aleatoria. Estos registros técnicos excluyen el contenido de mensajes y archivos, consultas de búsqueda, nombres, números de teléfono, identificadores de cuenta, correos, direcciones IP de visitantes y credenciales.</p>
    <p>Para medir el uso de las herramientas MCP por cuenta, cuando un agente usa una herramienta con tu autorización enviamos a PostHog el identificador interno de tu cuenta de Essoria, tu correo y tu nombre. PostHog vincula la primera sesión autorizada a tu perfil y asocia las llamadas posteriores a la misma cuenta. Registramos la finalidad en categorías, como preparar una respuesta o verificar una entrega. Si el agente la deja en blanco, la estimamos a partir de la herramienta utilizada. No enviamos los argumentos, las respuestas, el contenido de las conversaciones ni las credenciales.</p>
    <p>Cuando ocurre un fallo, el servidor de Essoria puede enviar a Sentry y PostHog el tipo de error, la sección, la versión del software, el archivo y la línea afectados, la hora y una referencia aleatoria por incidente. Los informes excluyen mensajes, números de teléfono, correos, identificadores de cuenta, direcciones IP de visitantes, códigos QR, credenciales y enlaces privados. No grabamos sesiones ni creamos perfiles de actividad con estos informes.</p>
    <h2>Control, conservación y eliminación</h2>
    <p>Mantenemos los datos de tu cuenta y de las instancias QR mientras las conserves. Al eliminarlas retiramos las sesiones y los datos asociados de la base activa. Las copias de recuperación cifradas pueden contener datos anteriores hasta 30 días. Eliminar los datos locales no borra la copia de los destinatarios ni los activos de tu negocio en Meta. Consulta <a href="/eliminacion-de-datos">cómo borrar tus datos</a>.</p>
    <p>Para evitar que se canjee dos veces la misma promoción, conservamos una huella protegida de tu correo y, si te registraste con Google, de tu identificador de Google. En el registro de canjes no guardamos esos datos en texto legible. Las huellas permanecen mientras dure la promoción, incluso si eliminas la cuenta.</p>
    <p>Para solicitar acceso, rectificación, cancelación u oposición, limitar el uso o divulgación, o revocar tu consentimiento, utiliza <a href="/contacto">Contacto</a> o el correo indicado arriba. Incluye tu nombre, un medio de respuesta, los datos y el derecho que deseas ejercer. Verificaremos tu identidad o representación mediante un canal privado. No envíes contraseñas, códigos ni documentos de identidad por el formulario inicial.</p>
    <h2>Cambios en este aviso</h2>
    <p>Publicaremos los cambios en esta página con la fecha de la nueva versión. Si un uso nuevo requiere tu consentimiento, te lo pediremos antes de iniciarlo.</p>
  </article>`,
};
export const deletion = {
  title: "Eliminación de datos",
  description:
    "Cómo desconectar un canal de Meta, retirar Google o borrar la cuenta de Essoria y sus datos.",
  body: `<div class="document-opening"><h1>Elimina tus datos.</h1><p class="lead">Puedes retirar una conexión o borrar tu cuenta completa.</p></div>
  <article class="reading-copy"><h2>Messenger, Instagram y WhatsApp Business</h2>
    <p>En <a href="/app/canales">Conexiones</a>, selecciona Desconectar y confirma. Eliminamos las credenciales y conversaciones de esa conexión en Essoria. Si una página también está conectada a Instagram, ambas bandejas de esa conexión se retiran juntas. Para retirar el permiso en Meta, abre las <a href="https://www.facebook.com/settings?tab=business_tools" rel="noopener">integraciones comerciales de Facebook</a>, selecciona Essoria y elige Eliminar.</p>
    <p>Al recibir una solicitud válida de eliminación desde Meta, borramos de la base activa los canales y datos asociados a ese identificador. Meta te mostrará un enlace de consulta y un código de confirmación. Guarda el código si necesitas ponerte en contacto con nosotros.</p>
    <h2>Google y dispositivos vinculados</h2>
    <p>En <a href="/app/cuenta">Mi cuenta</a> puedes desvincular Google. Para eliminar una instancia de WhatsApp por QR, entra en <a href="/app/conexiones">Instancias</a>, elige la que deseas retirar y confirma su eliminación. Revisa también la lista de dispositivos vinculados en tu teléfono.</p>
    <h2>Borrar tu cuenta de Essoria</h2>
    <p>Si canjeaste una invitación con créditos, conservamos una huella protegida del correo y, si corresponde, de la cuenta de Google mientras dure la promoción. Esto evita que se vuelva a canjear al crear otra cuenta.</p>
    <p>En Mi cuenta elige Eliminar cuenta, introduce tu contraseña y confirma con ELIMINAR. Si entraste con Google y aún no tienes contraseña, <a href="/recuperar">crea una mediante tu correo</a>. Al eliminar tu cuenta se retiran tus sesiones, conexiones de agentes, números, autorizaciones y mensajes guardados. Las copias cifradas de recuperación caducan en un máximo de 30 días.</p>
    <h2>Si no tienes acceso o escribiste a un negocio</h2>
    <p>Usa <a href="/contacto">Contacto</a> o escribe a <a href="mailto:contacto@kaizentrick.com">contacto@kaizentrick.com</a>. Indica el canal, el negocio y qué quieres eliminar. Te ayudaremos a verificar tu identidad y a tramitar la solicitud. No incluyas claves ni el contenido de tus conversaciones. Las copias que conserve el destinatario o la propia plataforma se gestionan con ellos.</p><a href="/privacidad">Aviso de privacidad →</a>
  </article>`,
};
