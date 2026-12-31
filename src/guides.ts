import { icon, startLink, welcomeOffer, type Availability } from "./home.js";
import { amountLabel, money, plan, trialDays, welcomeAmount } from "./plan.js";
import { guidePath, type Track } from "./operations.js";
import type { Request } from "express";

function discovery(req: Request, ref: URL | null, internal: boolean) {
  if (internal) return "internal";
  if (!ref) {
    const tag = req.query.utm_source;
    return tag === "chatgpt.com" || tag === "openai" ? "chatgpt" : "unknown";
  }
  switch (ref.hostname.replace(/^www\./, "")) {
    case "chatgpt.com":
    case "chat.openai.com":
      return "chatgpt";
    case "claude.ai":
      return "claude";
    case "gemini.google.com":
      return "gemini";
    case "perplexity.ai":
      return "perplexity";
    case "copilot.microsoft.com":
      return "copilot";
    case "google.com":
    case "google.com.mx":
    case "bing.com":
    case "duckduckgo.com":
      return "search";
    default:
      return "other";
  }
}

// Count only document navigations. Never forward a visitor's referrer, URL or query.
export function guideNavigation(req: Request, origin: string, track: Track) {
  if (
    req.method !== "GET" ||
    req.get("sec-fetch-dest") !== "document" ||
    req.get("sec-purpose")?.includes("prefetch") ||
    req.get("purpose") === "prefetch"
  )
    return;
  const ref = URL.parse(req.get("referer") ?? "");
  const internal = ref?.origin === origin;
  const signup = req.path === "/registro" || req.path === "/solicitar-acceso";
  const guide = guidePath.safeParse(
    signup ? (internal ? ref?.pathname : "") : req.path,
  );
  if (!guide.success) return;
  track({
    event: "guide",
    source: "web",
    guide: guide.data,
    discovery: discovery(req, ref, internal),
    outcome: signup ? "requested" : "ok",
  });
}

const copy = (value: string, label: string) =>
  `<div class="guide-example"><p class="guide-value">${value}</p><button type="button" class="button secondary compact" data-guide-copy aria-live="polite">Copiar ${label}</button></div>`;
const endpoint = copy("https://essoria.app/mcp", "URL");
const qrNotice = `<p>El QR usa Baileys, un cliente no oficial. Las <a href="https://www.whatsapp.com/legal/messaging-guidelines?lang=es_LA">normas de WhatsApp</a> prohíben los clientes no oficiales. Tu número puede sufrir restricciones o una suspensión. <a href="/guias/whatsapp-qr-o-api">Compara el QR y la API oficial</a> antes de vincularlo.</p>`;

export function guidePages(state: Availability) {
  const guides = [
    {
      path: "/guias/whatsapp-chatgpt",
      glyph: "chat",
      label: "WhatsApp con ChatGPT",
      summary:
        "Identifica preguntas de clientes que siguen sin respuesta, incluso en chats que ya leíste.",
      title: "¿Cómo consultar tus chats de WhatsApp desde ChatGPT?",
      description:
        "Si tu espacio de ChatGPT permite servidores MCP personalizados, puedes conectar Essoria por OAuth y pedirle que encuentre consultas pendientes sin darle permiso de envío.",
      body: `<h2>Comprueba primero tu acceso</h2>
      <p>En ChatGPT web, abre <strong>Plugins</strong> y busca la opción para añadir un servidor MCP personalizado. Si falta, revisa tu plan y los permisos con quien administra el espacio. <a href="https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt">OpenAI explica quién puede crear la conexión</a>.</p>
      <p>La consulta se hace dentro de ChatGPT. Essoria comparte los datos que pide el agente según tus permisos. El conector se configura manualmente y el plan de IA se contrata por separado.</p>
      ${qrNotice}
      <h2>Conecta una sola línea</h2>
      <ol><li>Sigue la <a href="/docs">guía de vinculación</a> y comprueba en Essoria que tu instancia está conectada.</li>
      <li>En Plugins, pulsa <strong>+</strong>, añade un servidor MCP y usa el nombre Essoria. Pega esta URL en el campo de conexión.</li></ol>
      ${endpoint}
      <p>Elige OAuth, revisa la advertencia y las herramientas solicitadas. Al abrirse Essoria, selecciona el número y la duración. Deja desactivado <strong>Permitir también el envío por QR</strong>. Abre una conversación nueva y selecciona Essoria.</p>
      <h2>Detecta consultas sin contestar</h2>
      ${copy("Revisa cinco chats recientes de trabajo. Busca preguntas del cliente que sigan pendientes aunque ya las haya leído. Dame la fecha, el chat y un borrador por caso. Si falta contexto, indícalo. No envíes nada.", "consulta")}
      <p>Un mensaje sin leer puede ser un simple gracias. Comprueba el último intercambio de cada caso antes de responder. Si faltan chats, revisa qué número autorizaste y <a href="/guias/buscar-mensajes-whatsapp">qué historial se sincronizó</a>.</p>`,
    },
    {
      path: "/guias/whatsapp-claude",
      glyph: "tasks",
      label: "WhatsApp con Claude",
      summary:
        "Resume los acuerdos de un grupo y confirma quién se encargará de cada tarea.",
      title: "¿Cómo resumir un grupo de WhatsApp con Claude?",
      description:
        "Conecta Claude a Essoria en modo de solo lectura. Puedes pedirle los acuerdos de un grupo y comprobar quién asumió cada tarea sin habilitar envíos.",
      body: `<h2>Decide qué puede leer Claude</h2>
      <p>El permiso de Essoria se concede por número. Pedir un resumen de un grupo acota la consulta, pero Claude podría consultar otros chats de la misma línea. Si necesitas aislar un solo grupo, evita conceder acceso a todo el número.</p>
      ${qrNotice}
      <h2>Añade el conector remoto</h2>
      <p>Con tu <a href="/docs">instancia vinculada</a>, abre <strong>Conectores</strong> en Claude y elige añadir un conector personalizado. En un espacio de equipo puede tener que habilitarlo el propietario. Usa el nombre Essoria y la siguiente dirección.</p>
      ${endpoint}
      <p>Selecciona OAuth y, si te pide cómo identificar al cliente, elige <strong>Registro automático (DCR)</strong>. Pulsa Conectar. En Essoria elige solo la línea de trabajo, una duración corta y deja desactivado el envío. Consulta la <a href="https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp">guía de conectores de Claude</a> si las opciones cambian según tu plan.</p>
      <h2>Separa acuerdos de propuestas</h2>
      ${copy("Busca el grupo de WhatsApp «Equipo de tienda». Si hay dos con ese nombre, pregúntame cuál. Resume los acuerdos de ayer en hora de Ciudad de México. Incluye responsable, fecha y hora del mensaje. Separa las propuestas sin confirmar. No envíes mensajes.", "consulta")}
      <p>Sustituye el nombre por el de tu grupo. Pide la referencia del mensaje cuando una fecha sea ambigua. Si solo querías un resumen puntual, revoca el acceso en <a href="/app/agentes">Agentes</a>.</p>`,
    },
    {
      path: "/guias/whatsapp-codex",
      glyph: "wire",
      label: "WhatsApp con Codex",
      summary:
        "Configura el servidor MCP desde la terminal y prueba la conexión sin compartir claves.",
      title: "¿Cómo conectar WhatsApp a Codex por MCP?",
      description:
        "Añade el servidor remoto de Essoria a Codex y autoriza tus números desde el navegador. OAuth permite elegir el acceso sin pegar claves en el chat.",
      body: `<h2>Configura el servidor en Codex CLI</h2>
      <p>Necesitas Codex CLI instalado, una cuenta de Essoria y al menos una <a href="/docs">conexión vinculada</a>. El servidor se ejecuta en Essoria. Puedes cerrar la terminal cuando termines la consulta.</p>
      ${qrNotice}
      <p>Si aún no tienes una entrada llamada Essoria, ejecuta este comando en tu terminal.</p>
      ${copy("codex mcp add essoria --url https://essoria.app/mcp", "comando")}
      <p>En el navegador, entra en Essoria y selecciona las líneas necesarias. Empieza con el envío desactivado. Si Codex ya tiene la entrada y necesitas iniciar sesión o cambiar los permisos, usa el nombre con el que la guardaste.</p>
      ${copy("codex mcp login essoria", "comando de acceso")}
      <h2>Verifica el acceso con una consulta pequeña</h2>
      <p>Comprueba la entrada con <code>codex mcp list</code>. Abre un chat nuevo en Codex y pide una consulta que puedas comprobar en el teléfono.</p>
      ${copy("Usa essoria_search para listar mis cuentas autorizadas. En WhatsApp por QR busca «pedido» y devuelve hasta cinco coincidencias con fecha, cuenta y chat, sin el texto del mensaje. No descargues archivos ni envíes nada.", "consulta")}
      <p>El agente puede pasar estos filtros a <code>essoria_search</code> para acotar el resultado. Cada campo <code>via</code> apunta a una posición en <code>sources</code>, empezando en cero.</p>
      <p class="guide-value"><code>{"target": "messages", "kind": "qr", "query": "pedido", "preview": 0, "limit": 5}</code></p>
      <h2>Si falta una cuenta</h2>
      <p>Revisa la lista de conexiones autorizadas. Al renovar, selecciona también las que quieras conservar. <code>whatsapp_account_list</code> muestra el estado de los números QR. <code>meta_channel_list</code> requiere autorización de los canales oficiales en prueba privada. Consulta el <a href="https://github.com/kaizentrick/essoria-connect/blob/main/docs/mcp.md">catálogo de herramientas MCP</a> para abrir un resultado específico.</p>`,
    },
    {
      path: "/guias/buscar-mensajes-whatsapp",
      glyph: "list",
      label: "Buscar mensajes y archivos",
      summary:
        "Encuentra un pedido o un PDF aunque no recuerdes quién lo envió.",
      title: "¿Cómo encontrar un PDF o un pedido en WhatsApp?",
      description:
        "Con Essoria puedes buscar en los chats sincronizados de varios números. Empieza por la fecha o el tipo de archivo y abre solo los resultados que reconozcas.",
      body: `<h2>Si olvidaste quién te mandó el PDF</h2>
      <p>Acota la búsqueda a los documentos recibidos en el periodo que recuerdes. Si conoces el nombre del chat o la línea, inclúyelos. El filtro de documentos usa el tipo de archivo. Para buscar dentro de un PDF, primero tendrás que abrirlo con un cliente compatible.</p>
      ${copy("Busca documentos que recibí por WhatsApp esta semana. Muéstrame los cinco más recientes con la cuenta, la fecha y el chat. Espera a que elija uno antes de abrirlo.", "consulta")}
      <p>El agente puede aplicar <code>media: "document"</code> y <code>fromMe: false</code> en <code>essoria_search</code>. También puede filtrar fotos, audios o videos. La descarga depende de que el archivo siga disponible y el cliente pueda abrirlo.</p>
      <h2>Si recuerdas una palabra del pedido</h2>
      ${copy("Busca «anticipo» en mis dos líneas de WhatsApp. Agrupa las coincidencias por número y chat. Enséñame primero cinco resultados con un fragmento corto. No envíes respuestas.", "consulta")}
      <p>Las vistas previas de búsqueda no marcan los mensajes como leídos. Al abrir el mensaje completo se respeta la opción <strong>Confirmaciones de lectura</strong> de cada <a href="/app/conexiones">instancia</a>.</p>
      <h2>Si el mensaje aparece en el teléfono y aquí falta</h2>
      <p>Primero confirma que el agente ve la línea correcta. Si el chat es reciente, revisa la conexión y espera a que termine la sincronización. Los mensajes antiguos dependen de lo que WhatsApp comparta al vincular. Prueba otra palabra y comprueba el original en el teléfono antes de concluir que nunca llegó.</p>
      <p>Si solo necesitas consultar un archivo una vez, puedes buscarlo directamente en WhatsApp. Para varias líneas consulta <a href="/guias/dos-numeros-whatsapp">cuánto cuestan dos números</a>.</p>`,
    },
    {
      path: "/guias/dos-numeros-whatsapp",
      glyph: "stack",
      label: "Dos números y un solo agente",
      summary: "Organiza tus líneas y separa los permisos de ventas y soporte.",
      title: "¿Cuánto cuesta conectar dos números de WhatsApp a una IA?",
      description: welcomeOffer(state)
        ? "Comparte los créditos de tu invitación entre dos números de WhatsApp y separa los permisos de ventas y soporte."
        : state.messagePricing
          ? "Conecta dos números con una recarga y comparte los envíos entre ventas y soporte."
          : `Dos números por QR en Essoria suman ${amountLabel(2)} al mes. La primera línea cuesta ${amountLabel()} y la segunda ${money(plan.extraPrice)}. Tu proveedor de IA se paga aparte.`,
      body: `${state.paidPlan ? "" : "<p>Estos precios son informativos. Los cobros están desactivados en esta instalación.</p>"}
      ${
        welcomeOffer(state)
          ? `<h2>Comparte tu saldo</h2><p>Al crear tu cuenta con esta invitación recibes ${welcomeAmount} créditos. Puedes conectar ambos números si hay cupo. Si Ventas envía 120 mensajes y Soporte 80, entre los dos usan 200 créditos. Recibir y consultar mensajes es gratis.</p>`
          : state.messagePricing
            ? `<h2>Comparte una recarga</h2><p>El plan gratis incluye un WhatsApp. Para usar dos números a la vez, comprueba el cupo y compra una recarga en Mi cuenta. Si compras 500 envíos y Ventas usa 120 y Soporte 80, quedan 300 entre ambos. Recibir y consultar mensajes no consume saldo.</p>`
            : `<h2>Calcula el costo mensual</h2>
      <p>Una instancia permite vincular un número. Los importes se expresan en dólares estadounidenses y se suman en una sola suscripción por empresa.</p>
      <table><caption>Plan ${plan.name} por mes</caption><thead><tr><th scope="col">Números por QR</th><th scope="col">Total mensual</th></tr></thead><tbody>${[1, 2, 3, 5].map((n) => `<tr><th scope="row">${n}</th><td>${amountLabel(n)}</td></tr>`).join("")}</tbody></table>
      <p>${state.signupOpen ? `La prueba de ${trialDays(state.trialRef)} días sin tarjeta incluye un número por QR sin tope mensual de envíos. Puedes enviar hasta ${plan.qrHourlyRequests} por hora, con al menos ${plan.qrIntervalSeconds} segundos entre envíos. Para tener dos líneas a la vez necesitas un plan de pago y cupo disponible.` : "El registro está limitado a cuentas con acceso."}</p>`
      }
      <h2>Separa ventas de soporte</h2>
      <p>En Instancias, asigna un nombre distinto a cada línea. Al autorizar tu agente elige ambas para buscar en las dos, o elige solo Ventas para limitar su acceso. El permiso de envío por QR se aplica al conjunto de líneas elegidas en esa autorización. Para que un agente lea ambas y otro solo responda en Ventas, crea dos autorizaciones con esos permisos.</p>
      <p>Si cambias de teléfono puedes reutilizar la instancia. ${state.messagePricing ? "Tu saldo está asociado a la cuenta y se conserva al retirar un teléfono." : "Si dejas de necesitar la segunda línea, reduce también la cantidad contratada en Mi cuenta. Quitar el teléfono por sí solo mantiene el precio."}</p>
      ${qrNotice}
      <p><a href="/precios">Consulta los precios y los límites de envío</a>.</p>`,
    },
    {
      path: "/guias/whatsapp-qr-o-api",
      glyph: "shield",
      label: "QR y API oficial",
      updated: "2026-12-30",
      summary:
        "Compara el historial, los permisos y los riesgos antes de vincular tu negocio.",
      title: "¿WhatsApp por QR o la API oficial para tu negocio?",
      description:
        "Si tu negocio depende del número, prioriza WhatsApp Business Platform. El QR usa un cliente no oficial.",
      body: `<h2>Qué cambia al vincular tu número</h2>
      <p>Con el QR, Essoria se conecta como dispositivo vinculado mediante Baileys. Las <a href="https://www.whatsapp.com/legal/messaging-guidelines?lang=es_LA">normas de WhatsApp</a> prohíben los clientes no oficiales. Existe riesgo de restricciones o suspensión, incluso si empiezas con permisos de lectura.</p>
      <p>La API oficial requiere activos de empresa y permisos de Meta. La disponibilidad de Instagram profesional, Messenger de Facebook y WhatsApp Business Platform depende de los permisos de tu cuenta.</p>
      <h2>Historial y archivos</h2>
      <p><strong>QR.</strong> El agente puede consultar grupos y chats que WhatsApp sincronice. Un dispositivo conectado puede tener un historial parcial. Los archivos anteriores pueden haber caducado.</p>
      <p><strong>API oficial.</strong> La bandeja de Essoria conserva mensajes hasta 30 días. En WhatsApp Business el historial previo depende de que la aplicación lo comparta. No cuentes con importar todas las conversaciones de tu teléfono.</p>
      <h2>Responder a un cliente</h2>
      <p>En QR el envío exige un permiso adicional. Essoria limita cada número a ${plan.qrHourlyRequests} solicitudes por hora con al menos ${plan.qrIntervalSeconds} segundos entre envíos. No se permiten campañas masivas.</p>
      <p>Por la vía oficial se aplican las <a href="https://business.whatsapp.com/policy">políticas de mensajería de WhatsApp Business</a>. Para responder desde el agente necesitas permiso y una ventana de respuesta abierta. Las tarifas de Meta se calculan por separado.</p>
      <h2>¿Puedo usar IA para atender pedidos en México?</h2>
      <p>Una tienda puede usar un proveedor de IA para preparar respuestas sobre sus pedidos si cumple las <a href="https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform">condiciones de WhatsApp Business, sección 4.7</a>. Limita el acceso a esa finalidad y verifica que el proveedor no use los datos para entrenar o mejorar modelos compartidos.</p>
      <p>Ofrecer al público un asistente de propósito general dentro de WhatsApp tiene restricciones adicionales. México no figura en la <a href="https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers">lista de mercados admitidos para ese uso</a> consultada en diciembre de 2026. Confirma con Meta cómo clasifica tu servicio antes de lanzarlo.</p>
      <h2>Si necesitas una integración oficial hoy</h2>
      <p>Revisa <a href="https://developers.facebook.com/docs/whatsapp/cloud-api/overview">Cloud API de Meta</a> o un proveedor autorizado. Consulta el estado de cada canal en <a href="/integraciones">Integraciones</a> antes de contratar.</p>`,
    },
  ] as const;
  return {
    "/guias": {
      title: "Guías de WhatsApp con IA y MCP",
      description:
        "Busca mensajes y archivos de WhatsApp con tu agente de IA, consulta los precios y compara el QR con la API oficial de Meta.",
      updated: "2026-12-30",
      body: `<div class="document-opening"><p class="eyebrow">Guías de Essoria</p><h1>WhatsApp con tu IA.</h1><p class="lead">Elige tu agente o empieza por lo que quieres resolver con tus mensajes.</p></div>
      <div class="catalog guide-index">${guides.map((g) => `<section><h2><a href="${g.path}">${icon(g.glyph)}${g.label}${icon("next")}</a></h2><p>${g.summary}</p></section>`).join("")}</div>
      <p class="guide-note"><a href="/agentes">Ver todos los agentes</a> · <a href="/docs">Guía de conexión</a></p>`,
    },
    ...Object.fromEntries(
      guides.map((g) => {
        const updated = "updated" in g ? g.updated : "2026-12-25";
        return [
          g.path,
          {
            title: g.title,
            description: g.description,
            updated,
            body: `<article class="guide-article"><header><a class="text-link" href="/guias">Guías de Essoria</a><h1>${g.title}</h1><p class="lead">${g.description}</p>
      <p class="guide-date">Actualizado el <time datetime="${updated}">${new Date(updated).toLocaleDateString("es-MX", { dateStyle: "long", timeZone: "UTC" })}</time></p></header>
      <div class="reading-copy">${g.body}</div>
      <footer><a class="text-link" href="/guias">Ver todas las guías ${icon("next")}</a>${startLink(state, "compact")}</footer></article>`,
          },
        ];
      }),
    ),
  };
}
