import { english } from "./language.js?v=1";

// Only Essoria status and error fields go through this lookup. Never pass message content.
const messages = new Map([
  ["Intenta de nuevo en unos segundos.", "Please try again in a few seconds."],
  [
    "Este enlace ya se usó o venció. Solicita uno nuevo.",
    "This link has expired or has already been used. Request a new one.",
  ],
  [
    "El registro está cerrado. Puedes solicitar acceso en la web.",
    "Sign-up is closed. You can request access on our website.",
  ],
  [
    "El correo no está disponible. Contacta al equipo de Essoria.",
    "Email is unavailable. Contact the Essoria team.",
  ],
  [
    "Confirma tu dirección desde la página de registro.",
    "Confirm your email address on the sign-up page.",
  ],
  ["Correo o contraseña incorrectos.", "Incorrect email or password."],
  [
    "La contraseña actual es incorrecta.",
    "Your current password is incorrect.",
  ],
  ["El acceso de Google no está disponible.", "Google sign-in is unavailable."],
  [
    "Establece otra forma de acceso antes de desvincular Google.",
    "Set up another way to sign in before disconnecting Google.",
  ],
  [
    "Esta invitación ya no está activa. Vuelve a la página de registro.",
    "This invitation is no longer active. Return to the sign-up page.",
  ],
  [
    "No se pudo crear la cuenta. Si ya tienes acceso, inicia sesión.",
    "Couldn’t create your account. If you already have one, sign in.",
  ],
  [
    "La capacidad de registro está mal configurada.",
    "The sign-up limit is configured incorrectly.",
  ],
  [
    "Se alcanzó la capacidad de registro. Contacta al equipo para solicitar acceso.",
    "Sign-up is full. Contact our team to request access.",
  ],
  [
    "El plan gratis incluye un WhatsApp. Ya tienes WhatsApp Cloud conectado.",
    "The free plan includes one WhatsApp number. You already have WhatsApp Cloud connected.",
  ],
  [
    "No pudimos confirmar el estado con Stripe. Actualiza tu cuenta antes de volver a intentarlo.",
    "We couldn’t confirm the status with Stripe. Refresh your account before trying again.",
  ],
  [
    "Revisa los campos obligatorios y el formato de los datos.",
    "Check the required fields and their format.",
  ],
  ["No se pudo completar la operación.", "Couldn’t complete this action."],
  ["Origen no permitido", "Origin not allowed"],
  [
    "Consulta guardada para revisión. Conserva este número de referencia.",
    "We saved your request for review. Keep this reference number.",
  ],
  ["Número no disponible.", "Number unavailable."],
  [
    "Revisa tu plan para volver a conectar números.",
    "Review your plan to reconnect numbers.",
  ],
  [
    "El plan gratis incluye un WhatsApp. Recarga mensajes en Mi cuenta para conectar más.",
    "The free plan includes one WhatsApp number. Buy a message pack in My account to connect more.",
  ],
  [
    "Ya usas todos los números de tu plan. Amplía tu suscripción desde Mi cuenta.",
    "All the numbers on your plan are in use. Upgrade your subscription in My account.",
  ],
  ["Número no disponible", "Number unavailable"],
  ["Conexión no disponible", "Connection unavailable"],
  ["Conexión no disponible.", "Connection unavailable."],
  [
    "Actualiza tu saldo antes de elegir tus cuentas.",
    "Refresh your balance before choosing your accounts.",
  ],
  [
    "Actualiza la página y elige una cuenta conectada de cada tipo.",
    "Refresh the page and choose one connected account of each type.",
  ],
  ["Contraseña incorrecta.", "Incorrect password."],
  [
    "Vuelve a entrar para confirmar la eliminación.",
    "Sign in again to confirm deletion.",
  ],
  [
    "Cuenta eliminada. Revisa los dispositivos vinculados en WhatsApp y retira los de Essoria que sigan en la lista.",
    "Account deleted. Check Linked devices in WhatsApp and remove any Essoria devices still listed.",
  ],
  [
    "Cuenta eliminada. Se solicitó la desvinculación a WhatsApp.",
    "Account deleted. We asked WhatsApp to unlink the device.",
  ],
  ["Cuenta eliminada.", "Account deleted."],
  [
    "Tu sesión terminó. Inicia sesión de nuevo; no repetimos la acción anterior.",
    "Your session expired. Sign in again. We didn’t repeat the last action.",
  ],
  ["Instancia no disponible.", "Instance unavailable."],
  ["Vuelve a autorizar los canales.", "Authorize the channels again."],
  [
    "Revisa la facturación de los números seleccionados.",
    "Check billing for the selected numbers.",
  ],
  [
    "Ya tienes cinco conexiones de agente. Revoca una para conectar otra.",
    "You already have five agent connections. Revoke one before connecting another.",
  ],
  [
    "Selecciona conexiones de tu empresa.",
    "Select connections that belong to your business.",
  ],
  [
    "Selecciona canales de tu empresa.",
    "Select channels that belong to your business.",
  ],
  ["Servicio ocupado. Intenta más tarde.", "Service busy. Try again later."],
  [
    "Demasiados intentos. Intenta más tarde.",
    "Too many attempts. Try again later.",
  ],
  [
    "El acceso está pausado. Revisa los números de tu plan y la facturación antes de continuar.",
    "Access is paused. Check the numbers on your plan and your billing details before continuing.",
  ],
  [
    "La cuenta no tiene acceso activo.",
    "This account doesn’t have active access.",
  ],
  [
    "El envío ya se procesó. Consulta su estado.",
    "This send request has already been processed. Check its status.",
  ],
  ["Falta la referencia del envío.", "The send reference is missing."],
  [
    "El envío no está autorizado.",
    "You don’t have permission to send this message.",
  ],
  ["Selecciona un canal.", "Select a channel."],
  [
    "Elige una cantidad válida de números.",
    "Choose a valid number of phone numbers.",
  ],
  [
    "Actualiza la página para ver el importe vigente.",
    "Refresh the page to see the current price.",
  ],
  [
    "Los cobros están desactivados. No se realizará ningún cargo desde esta página.",
    "Payments are disabled. You won’t be charged on this page.",
  ],
  [
    "Los cobros todavía no están habilitados para Essoria.",
    "Payments aren’t enabled for Essoria yet.",
  ],
  [
    "La cuenta de cobro debe pertenecer a la marca Essoria y usar essoria.app.",
    "The billing account must belong to Essoria and use essoria.app.",
  ],
  [
    "Stripe todavía no habilita los cobros y depósitos de Essoria.",
    "Stripe hasn’t enabled charges and payouts for Essoria yet.",
  ],
  ["La cuenta ya no está disponible.", "This account is no longer available."],
  [
    "No se pudo confirmar la sesión vencida de Stripe.",
    "Couldn’t verify the expired Stripe session.",
  ],
  [
    "La sesión de pago no coincide con tu cuenta.",
    "The checkout session doesn’t match your account.",
  ],
  [
    "El importe de Stripe no coincide con el total mostrado. No se abrió el pago.",
    "The amount in Stripe doesn’t match the total shown. Checkout didn’t open.",
  ],
  [
    "Stripe no devolvió una página de pago.",
    "Stripe didn’t return a checkout page.",
  ],
  [
    "El pago de Stripe no coincide con tu recarga.",
    "The Stripe payment doesn’t match your message pack.",
  ],
  [
    "Falta confirmar la recarga con Stripe.",
    "Stripe hasn’t confirmed the purchase yet.",
  ],
  [
    "Actualiza la página para ver los paquetes vigentes.",
    "Refresh the page to see the available message packs.",
  ],
  [
    "Revisa primero el estado de tu plan actual.",
    "Check your current plan first.",
  ],
  ["El pago anterior sigue abierto.", "The previous checkout is still open."],
  [
    "Ya recibimos el pedido anterior. Actualiza tu saldo antes de volver a comprar.",
    "We’ve received your previous order. Refresh your balance before buying again.",
  ],
  [
    "Actualiza tu saldo antes de continuar.",
    "Refresh your balance before continuing.",
  ],
  [
    "Retira primero las instancias que ya no necesites. No borraremos tus datos automáticamente.",
    "Remove any instances you no longer need first. We won’t delete your data automatically.",
  ],
  [
    "Actualiza la página para elegir una recarga de mensajes.",
    "Refresh the page to choose a message pack.",
  ],
  [
    "Tu acceso de propietario ya está activo.",
    "You already have owner access.",
  ],
  [
    "Ya tienes una suscripción. Usa Gestionar suscripción.",
    "You already have a subscription. Select Manage subscription.",
  ],
  [
    "Ya existe una suscripción. Actualiza tu cuenta para ver su estado.",
    "A subscription already exists. Refresh your account to check its status.",
  ],
  [
    "Ya recibimos este pedido. Actualiza tu cuenta para ver el resultado.",
    "We’ve received this order. Refresh your account to see the result.",
  ],
  [
    "El pedido anterior sigue pendiente.",
    "Your previous order is still pending.",
  ],
  ["Revisa la suscripción de tu cuenta.", "Review your account subscription."],
  [
    "Ya no se venden instancias adicionales.",
    "Additional instances are no longer for sale.",
  ],
  ["Elige una sola operación.", "Choose one action."],
  [
    "Todavía no tienes una suscripción de pago.",
    "You don’t have a paid subscription yet.",
  ],
  [
    "Actualiza el estado de tu suscripción.",
    "Refresh your subscription status.",
  ],
  [
    "La renovación ya está cancelada. Actualiza el estado.",
    "Renewal has already been canceled. Refresh the status.",
  ],
  [
    "Revisa tu suscripción antes de cambiar la cantidad.",
    "Review your subscription before changing the quantity.",
  ],
  [
    "Actualiza la página para ver la cantidad y el estado de pago actuales.",
    "Refresh the page to see the current quantity and payment status.",
  ],
  ["El pago sigue abierto.", "Checkout is still open."],
  [
    "Hay una recarga en proceso o recién pagada. Actualiza tu saldo antes de eliminar la cuenta.",
    "A payment is pending or was just completed. Refresh your balance before deleting your account.",
  ],
  [
    "La suscripción acaba de cambiar. Confirma de nuevo la eliminación.",
    "Your subscription just changed. Confirm deletion again.",
  ],
  [
    "Hay una suscripción por conciliar. Revisa la facturación antes de eliminar tu cuenta.",
    "A subscription needs review. Check billing before deleting your account.",
  ],
  [
    "Stripe no ha confirmado la cancelación.",
    "Stripe hasn’t confirmed the cancellation.",
  ],
  [
    "Hay más de una suscripción pendiente de revisión.",
    "More than one subscription needs review.",
  ],
  ["Configuración de capacidad QR no válida.", "Invalid QR capacity settings."],
  [
    "No hay espacio para más números QR en este momento. Vuelve a intentarlo más tarde o contacta a soporte. No se realizó ningún cobro.",
    "There’s no room for more QR numbers right now. Try again later or contact support. You haven’t been charged.",
  ],
  ["El envío de correo no está disponible.", "Email delivery is unavailable."],
  [
    "Recupera la conexión y usa el mismo requestId.",
    "Restore the connection and use the same requestId.",
  ],
  [
    "Vuelve a vincular el mismo WhatsApp por QR y revisa el permiso del agente.",
    "Link the same WhatsApp account again by QR and check the agent’s permissions.",
  ],
  [
    "Abre la instancia y pulsa Reconectar teléfono. Comprueba que no esté abierta en otro dispositivo.",
    "Open the instance and select Reconnect phone. Make sure it isn’t open on another device.",
  ],
  [
    "WhatsApp rechazó el conector. Revisa su versión antes de reanudar.",
    "WhatsApp rejected the connector. Check its version before resuming.",
  ],
  [
    "Essoria está reconectando WhatsApp. Comprueba whatsapp_account_status hasta que indique open.",
    "Essoria is reconnecting to WhatsApp. Check whatsapp_account_status until it says open.",
  ],
  [
    "Renueva el acceso del canal en Meta y revisa el permiso del agente.",
    "Renew channel access in Meta and check the agent’s permissions.",
  ],
  [
    "Revisa el estado del canal en Conexiones antes de reintentar.",
    "Check the channel in Connections before trying again.",
  ],
  [
    "Sin envíos disponibles. Espera la renovación mensual o recarga en Mi cuenta.",
    "You’re out of sends. Wait for the monthly reset or buy a message pack in My account.",
  ],
  [
    "Sin saldo para enviar. Recarga mensajes en Mi cuenta.",
    "You’re out of credits. Buy a message pack in My account.",
  ],
  ["Sesión de autorización no válida.", "Invalid authorization session."],
  [
    "La autorización venció. Vuelve a intentarlo.",
    "Authorization expired. Try again.",
  ],
  ["Google no autorizó esta cuenta.", "Google didn’t authorize this account."],
  ["Cuenta no verificada.", "Account not verified."],
  [
    "El tipo MIME no corresponde al archivo.",
    "The MIME type doesn’t match the file.",
  ],
  [
    "Este archivo no tiene un enlace de Meta válido.",
    "This file doesn’t have a valid Meta link.",
  ],
  [
    "No se pudo descargar el archivo de Meta.",
    "Couldn’t download the file from Meta.",
  ],
  [
    "El archivo venció o ya no está disponible en Meta.",
    "This file has expired or is no longer available from Meta.",
  ],
  [
    "No se completó la descarga del archivo.",
    "The file download didn’t finish.",
  ],
  [
    "Meta no devolvió datos para este archivo.",
    "Meta returned no data for this file.",
  ],
  [
    "No se encontró el canal o se venció la autorización. Conéctalo de nuevo.",
    "The channel wasn’t found or authorization expired. Connect it again.",
  ],
  [
    "Este canal requiere una cuenta de pruebas autorizada.",
    "This channel requires an authorized test account.",
  ],
  ["El servicio se está cerrando.", "The service is shutting down."],
  [
    "Tu periodo de acceso terminó. Puedes retirar los canales que conectaste.",
    "Your access period has ended. You can remove the channels you connected.",
  ],
  ["Conexión en curso", "Connecting"],
  [
    "Este archivo ya no está disponible en Meta.",
    "This file is no longer available from Meta.",
  ],
  [
    "Ya hay una operación en curso para esta conexión.",
    "An action is already in progress for this connection.",
  ],
  [
    "Selecciona menos activos comerciales en Meta.",
    "Select fewer business assets in Meta.",
  ],
  [
    "Este activo ya está conectado a otro espacio. Retíralo allí antes de continuar.",
    "This asset is already connected to another workspace. Remove it there before continuing.",
  ],
  [
    "El plan gratis permite una conexión de cada tipo. Recarga para conectar más.",
    "The free plan allows one connection of each type. Buy a message pack to connect more.",
  ],
  [
    "El plan gratis incluye un WhatsApp. Ya tienes un número por QR.",
    "The free plan includes one WhatsApp number. You already have one linked by QR.",
  ],
  [
    "Solo se puede activar un número nuevo pendiente de registro.",
    "You can only activate a new number awaiting registration.",
  ],
  [
    "Registro ya solicitado. Actualiza la conexión para verificar el resultado.",
    "Registration was already requested. Refresh the connection to check the result.",
  ],
  [
    "Ya solicitaste esa plantilla. Consulta su estado antes de continuar.",
    "You’ve already requested this template. Check its status before continuing.",
  ],
  [
    "No se pudo confirmar el resultado en Meta. Revisa la bandeja antes de repetir la acción.",
    "We couldn’t confirm the result with Meta. Check your inbox before repeating this action.",
  ],
  [
    "El acceso a Meta venció. Vuelve a conectar el canal.",
    "Your Meta access expired. Reconnect the channel.",
  ],
  [
    "Meta no autorizó esta operación. Comprueba los permisos del negocio y del activo.",
    "Meta didn’t authorize this action. Check the permissions for the business and the asset.",
  ],
  [
    "Se alcanzó el límite de Meta. Espera unos minutos.",
    "You’ve reached Meta’s limit. Wait a few minutes.",
  ],
  [
    "Ya terminó la ventana de atención de WhatsApp.",
    "The WhatsApp reply window has closed.",
  ],
  [
    "Meta no pudo completar la operación. Revisa el activo y sus permisos.",
    "Meta couldn’t complete this action. Check the asset and its permissions.",
  ],
  [
    "Autoriza menos activos para mostrar la lista completa.",
    "Authorize fewer assets to see the full list.",
  ],
  ["Formato de foto no disponible.", "This photo format isn’t available."],
  [
    "Ese archivo no está disponible en Meta.",
    "This file isn’t available from Meta.",
  ],
  ["Conversación no disponible.", "Conversation unavailable."],
  [
    "Instagram solo admite PDF como documento. No se envió el archivo.",
    "Instagram only supports PDF documents. The file wasn’t sent.",
  ],
  [
    "Este canal no admite texto junto al adjunto. Envía el archivo sin descripción.",
    "This channel doesn’t support text with attachments. Send the file without a caption.",
  ],
  [
    "Este envío ya se utilizó con otro mensaje.",
    "This send request was already used for a different message.",
  ],
  [
    "La ventana de respuesta terminó. Espera otro mensaje de esta persona.",
    "The reply window has closed. Wait for another message from this person.",
  ],
  [
    "No se envió el adjunto. Comprueba el acceso al canal, el formato y la ventana de respuesta. Consulta meta_message_status con el requestId antes de volver a intentarlo.",
    "The attachment wasn’t sent. Check channel access, the file format and the reply window. Check meta_message_status with the same requestId before trying again.",
  ],
  [
    "Referencia de historial no disponible. Vuelve a listar las conversaciones de este canal.",
    "The history reference is no longer available. List this channel’s conversations again.",
  ],
  [
    "Conversación no disponible. Actualiza la bandeja.",
    "Conversation unavailable. Refresh the inbox.",
  ],
  [
    "Vuelve a vincular el teléfono en Instancias.",
    "Link the phone again in Instances.",
  ],
  [
    "WhatsApp se está reconectando. Espera unos segundos e inténtalo de nuevo.",
    "WhatsApp is reconnecting. Wait a few seconds and try again.",
  ],
  [
    "Esta solicitud ya se usó para otro mensaje.",
    "This request was already used for another message.",
  ],
  [
    "Tu sesión terminó. Inicia sesión de nuevo.",
    "Your session expired. Sign in again.",
  ],
  [
    "Alcanzaste el límite de frecuencia. Espera antes de volver a intentarlo.",
    "You’ve reached the rate limit. Wait before trying again.",
  ],
  [
    "No se pudo enviar la respuesta. Comprueba el chat en WhatsApp.",
    "Couldn’t send your reply. Check the chat in WhatsApp.",
  ],
  [
    "No se pudo descargar el archivo. Comprueba si sigue disponible en WhatsApp.",
    "Couldn’t download the file. Check whether it’s still available in WhatsApp.",
  ],
  [
    "Revisa el acceso y la cantidad de números de tu plan en Mi cuenta.",
    "Check access and the number of phone numbers on your plan in My account.",
  ],
  [
    "Esta solicitud ya se usó en otra instancia.",
    "This request was already used for another instance.",
  ],
  [
    "No se pudo procesar un evento de WhatsApp.",
    "Couldn’t process a WhatsApp event.",
  ],
  [
    "Solicita de 1 a 50 mensajes en una instancia vinculada.",
    "Request 1 to 50 messages from a linked instance.",
  ],
  [
    "Necesitas un mensaje previo en ese chat.",
    "You need an earlier message in this chat.",
  ],
  [
    "Hay una solicitud reciente. Espera un minuto y revisa el chat.",
    "A request was made recently. Wait a minute and check the chat.",
  ],
  [
    "WhatsApp decidirá qué historial puede compartir. Los mensajes llegarán por lotes.",
    "WhatsApp decides how much history to share. Messages will arrive in batches.",
  ],
  [
    "WhatsApp no confirmó la solicitud. Revisa la conexión y los mensajes antes de repetirla.",
    "WhatsApp didn’t confirm the request. Check the connection and messages before trying again.",
  ],
  [
    "Ya se está eliminando esta instancia.",
    "This instance is already being deleted.",
  ],
  [
    "El destinatario cambió. Actualiza la conversación.",
    "The recipient changed. Refresh the conversation.",
  ],
  [
    "No se puede responder en este grupo de WhatsApp.",
    "You can’t reply in this WhatsApp group.",
  ],
  [
    "Este mensaje no tiene un adjunto descargable.",
    "This message has no downloadable attachment.",
  ],
  [
    "Este adjunto es de una sola vista y no está disponible para agentes.",
    "This attachment is view-once and isn’t available to agents.",
  ],
  [
    "No se pudo descargar el adjunto. Puede haber vencido en WhatsApp.",
    "Couldn’t download the attachment. It may have expired in WhatsApp.",
  ],
  ["El adjunto de WhatsApp está vacío.", "The WhatsApp attachment is empty."],
  ["Filtro no válido.", "Invalid filter."],
  ["Acción no disponible.", "Action unavailable."],
  ["Revisa los datos de la solicitud.", "Check the request details."],
  ["El folio no existe.", "Ticket not found."],
  [
    "La solicitud cambió. Actualiza la bandeja antes de continuar.",
    "This request changed. Refresh the inbox before continuing.",
  ],
  ["Reabre el folio antes de responder.", "Reopen the ticket before replying."],
  [
    "No se puede enviar correo a este folio.",
    "You can’t send email for this ticket.",
  ],
  [
    "El envío anterior quedó sin confirmar. No lo repitas.",
    "We couldn’t confirm the previous send. Don’t repeat it.",
  ],
  ["Ya se envió esta respuesta.", "This reply has already been sent."],
  [
    "No pudimos confirmar el envío. No lo repitas.",
    "We couldn’t confirm the send. Don’t repeat it.",
  ],
  [
    "Pega únicamente la cabecera de autorización de Cursor.",
    "Paste only the Cursor authorization header.",
  ],
  [
    "Copia la clave del webhook desde tu automatización de Cursor.",
    "Copy the webhook key from your Cursor automation.",
  ],
  [
    "Usa una URL HTTPS pública con nombre de dominio.",
    "Use a public HTTPS URL with a domain name.",
  ],
  ["Destino no público", "Destination isn’t public"],
  ["Sin dirección IPv4 pública", "No public IPv4 address"],
  ["Respuesta demasiado grande", "Response too large"],
  [
    "Falta la clave del webhook de Cursor.",
    "The Cursor webhook key is missing.",
  ],
  ["Receptor no confirmó", "The recipient didn’t confirm"],
  ["Pega la URL del webhook de tu agente.", "Paste your agent’s webhook URL."],
  ["Indica al menos un contacto.", "Enter at least one contact."],
  [
    "Cursor necesita la clave de su webhook.",
    "Cursor requires its webhook key.",
  ],
  [
    "Pega la URL completa del webhook de Cursor Automations.",
    "Paste the full URL of your Cursor Automations webhook.",
  ],
  [
    "La sesión cambió. Vuelve a autorizar el número en el agente.",
    "The session changed. Authorize the number again in your agent.",
  ],
  [
    "El permiso del agente cambió. Revisa el acceso antes de continuar.",
    "The agent’s permissions changed. Review access before continuing.",
  ],
  ["Vuelve a seleccionar la conversación.", "Select the conversation again."],
  [
    "Cantidad de instancias fuera del rango permitido.",
    "The number of instances is outside the allowed range.",
  ],
  [
    "Hay otra transferencia en curso. Espera unos segundos. Para un envío conserva el mismo requestId.",
    "Another transfer is in progress. Wait a few seconds. If sending a message, keep the same requestId.",
  ],
  ["Acceso de operador requerido.", "Operator access required."],
  ["Página no válida.", "Invalid page."],
]);

export function uiMessage(message) {
  if (!english || typeof message !== "string") return message;
  if (messages.has(message)) return messages.get(message);
  const prefix = "No se envió el mensaje. ";
  if (message.startsWith(prefix))
    return (
      "The message wasn’t sent. " + uiMessage(message.slice(prefix.length))
    );
  return message
    .replace(
      /^El archivo supera el límite de (\d+ (?:MiB|bytes))\. Prueba con un archivo más pequeño\.$/,
      "The file exceeds the $1 limit. Try a smaller file.",
    )
    .replace(
      /^Envío pausado para este número\. Espera (\d+) s\. El mensaje no se envió ni quedó en cola\.$/,
      "Sending is paused for this number. Wait $1 s. The message wasn’t sent or queued.",
    )
    .replace(
      /^Alcanzaste las (\d+) respuestas de los canales oficiales de este período\. Puedes seguir recibiendo mensajes\.$/,
      "You’ve reached the limit of $1 replies on official channels for this period. You can still receive messages.",
    )
    .replace(
      /^El precio configurado no coincide con Essoria Inicio de (.+) mensuales para la primera instancia\.$/,
      "The configured price doesn’t match the Essoria Inicio rate of $1 per month for the first instance.",
    );
}
