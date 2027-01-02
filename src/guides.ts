import { icon, startLink, welcomeOffer, type Availability } from "./home.js";
import { amountLabel, money, plan, trialDays, welcomeAmount } from "./plan.js";
import { guidePath, type Track } from "./operations.js";
import { translator, sourcePath } from "./locale.js";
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
    case "github.com":
      return "github";
    case "glama.ai":
      return "glama";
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
export function guideNavigation(
  req: Request,
  opened: string,
  origin: string,
  track: Track,
) {
  if (
    req.method !== "GET" ||
    req.get("sec-fetch-dest") !== "document" ||
    req.get("sec-purpose")?.includes("prefetch") ||
    req.get("purpose") === "prefetch"
  )
    return;
  const ref = URL.parse(req.get("referer") ?? "");
  const internal = ref?.origin === origin;
  const path = sourcePath(opened);
  const signup = path === "/registro" || path === "/solicitar-acceso";
  const page = signup ? (internal ? ref.pathname : "") : opened;
  const guide = guidePath.safeParse(page.toLowerCase().replace(/\/$/, ""));
  if (!guide.success) return;
  track({
    event: "guide",
    source: "web",
    guide: guide.data,
    discovery: discovery(req, ref, internal),
    outcome: signup ? "requested" : "ok",
  });
}

export function guidePages(state: Availability) {
  const tr = translator(state.locale);
  const copy = (value: string, label: string) =>
    `<div class="guide-example"><p class="guide-value">${value}</p><button type="button" class="button secondary compact" data-guide-copy aria-live="polite">${tr("Copiar", "Copy")} ${label}</button></div>`;
  const endpoint = copy("https://essoria.app/mcp", "URL");
  const qrNotice = `<p>${tr("El QR usa Baileys, un cliente no oficial. Las", "QR linking uses Baileys, an unofficial client. The")} <a href="https://www.whatsapp.com/legal/messaging-guidelines?lang=${tr("es_LA", "en_US")}">${tr("normas de WhatsApp", "WhatsApp messaging guidelines")}</a> ${tr("prohíben los clientes no oficiales. Tu número puede sufrir restricciones o una suspensión.", "prohibit unofficial clients. WhatsApp may restrict or suspend your number.")} <a href="/guias/whatsapp-qr-o-api">${tr("Compara el QR y la API oficial", "Compare QR and the official API")}</a> ${tr("antes de vincularlo.", "before linking your number.")}</p>`;

  const guides = [
    {
      path: "/guias/whatsapp-chatgpt",
      glyph: "chat",
      label: tr("WhatsApp con ChatGPT", "WhatsApp with ChatGPT"),
      summary: tr(
        "Identifica preguntas de clientes que siguen sin respuesta, incluso en chats que ya leíste.",
        "Find unanswered customer questions, even in chats you’ve already read.",
      ),
      title: tr(
        "¿Cómo consultar tus chats de WhatsApp desde ChatGPT?",
        "How can I search my WhatsApp chats in ChatGPT?",
      ),
      description: tr(
        "Si tu espacio de ChatGPT permite servidores MCP personalizados, puedes conectar Essoria por OAuth y pedirle que encuentre consultas pendientes sin darle permiso de envío.",
        "If your ChatGPT workspace supports custom MCP servers, connect Essoria via OAuth and find unanswered questions without allowing your agent to send messages.",
      ),
      body: `<h2>${tr("Comprueba primero tu acceso", "Check your access first")}</h2>
      <p>${tr("En ChatGPT web, abre", "On the ChatGPT website, open")} <strong>Plugins</strong> ${tr("y busca la opción para añadir un servidor MCP personalizado. Si falta, revisa tu plan y los permisos con quien administra el espacio.", "and look for the option to add a custom MCP server. If it’s missing, check your plan and permissions with your workspace administrator.")} <a href="https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt">${tr("OpenAI explica quién puede crear la conexión", "OpenAI explains who can create connections")}</a>.</p>
      <p>${tr("La consulta se hace dentro de ChatGPT. Essoria comparte los datos que pide el agente según tus permisos. El conector se configura manualmente y el plan de IA se contrata por separado.", "You ask questions in ChatGPT. Essoria shares the data your agent requests within your permissions. You set up the connector manually and pay for your AI plan separately.")}</p>
      ${qrNotice}
      <h2>${tr("Conecta una sola línea", "Connect a single number")}</h2>
      <ol><li>${tr("Sigue la", "Follow the")} <a href="/docs">${tr("guía de vinculación", "linking guide")}</a> ${tr("y comprueba en Essoria que tu instancia está conectada.", "and check that your instance is connected in Essoria.")}</li>
      <li>${tr("En Plugins, pulsa", "In Plugins, select")} <strong>+</strong>${tr(", añade un servidor MCP y usa el nombre Essoria. Pega esta URL en el campo de conexión.", ", add an MCP server and name it Essoria. Paste this URL into the connection field.")}</li></ol>
      ${endpoint}
      <p>${tr("Elige OAuth, revisa la advertencia y las herramientas solicitadas. Al abrirse Essoria, selecciona el número y la duración. Deja desactivado", "Choose OAuth. Review the warning and requested tools. When Essoria opens, select the number and access duration. Leave this option off →")} <strong>${tr("Permitir también el envío por QR", "Also allow sending via QR")}</strong>${tr(". Abre una conversación nueva y selecciona Essoria.", ". Start a new conversation and select Essoria.")}</p>
      <h2>${tr("Detecta consultas sin contestar", "Find unanswered questions")}</h2>
      ${copy(tr("Revisa cinco chats recientes de trabajo. Busca preguntas del cliente que sigan pendientes aunque ya las haya leído. Dame la fecha, el chat y un borrador por caso. Si falta contexto, indícalo. No envíes nada.", "Check five recent work chats. Find customer questions I haven’t answered, even if I’ve already read them. Give me the date, chat and a draft reply for each. Flag any missing context. Don’t send anything."), tr("consulta", "prompt"))}
      <p>${tr("Un mensaje sin leer puede ser un simple gracias. Comprueba el último intercambio de cada caso antes de responder. Si faltan chats, revisa qué número autorizaste y", "An unread message might just say thanks. Check the latest exchange in each chat before replying. If chats are missing, check which number you authorized and")} <a href="/guias/buscar-mensajes-whatsapp">${tr("qué historial se sincronizó", "how much history synced")}</a>.</p>`,
    },
    {
      path: "/guias/whatsapp-claude",
      glyph: "tasks",
      label: tr("WhatsApp con Claude", "WhatsApp with Claude"),
      summary: tr(
        "Resume los acuerdos de un grupo y confirma quién se encargará de cada tarea.",
        "Summarize group decisions and check who’s responsible for each task.",
      ),
      title: tr(
        "¿Cómo resumir un grupo de WhatsApp con Claude?",
        "How do I summarize a WhatsApp group with Claude?",
      ),
      description: tr(
        "Conecta Claude a Essoria en modo de solo lectura. Puedes pedirle los acuerdos de un grupo y comprobar quién asumió cada tarea sin habilitar envíos.",
        "Connect Claude to Essoria with read-only access. Review group decisions and see who took on each task without enabling sending.",
      ),
      body: `<h2>${tr("Decide qué puede leer Claude", "Decide what Claude can read")}</h2>
      <p>${tr("El permiso de Essoria se concede por número. Pedir un resumen de un grupo acota la consulta, pero Claude podría consultar otros chats de la misma línea. Si necesitas aislar un solo grupo, evita conceder acceso a todo el número.", "Essoria grants access per number. Asking for a summary of one group narrows the request, but Claude could still read other chats on the same number. If you need to isolate a group, avoid granting access to the entire number.")}</p>
      ${qrNotice}
      <h2>${tr("Añade el conector remoto", "Add the remote connector")}</h2>
      <p>${tr("Con tu", "Once your")} <a href="/docs">${tr("instancia vinculada", "instance is linked")}</a>${tr(", abre", ", open")} <strong>${tr("Conectores", "Connectors")}</strong> ${tr("en Claude y elige añadir un conector personalizado. En un espacio de equipo puede tener que habilitarlo el propietario. Usa el nombre Essoria y la siguiente dirección.", "in Claude and add a custom connector. In a team workspace, the owner may need to enable this first. Use Essoria as the name and enter the following address.")}</p>
      ${endpoint}
      <p>${tr("Selecciona OAuth y, si te pide cómo identificar al cliente, elige", "Choose OAuth. If prompted for a client identification method, select")} <strong>${tr("Registro automático (DCR)", "Dynamic Client Registration (DCR)")}</strong>${tr(". Pulsa Conectar. En Essoria elige solo la línea de trabajo, una duración corta y deja desactivado el envío. Consulta la", ". Select Connect. In Essoria, choose only your work number, set a short duration and leave sending off. See the")} <a href="https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp">${tr("guía de conectores de Claude", "Claude connectors guide")}</a> ${tr("si las opciones cambian según tu plan.", "if options differ for your plan.")}</p>
      <h2>${tr("Separa acuerdos de propuestas", "Separate decisions from proposals")}</h2>
      ${copy(tr("Busca el grupo de WhatsApp «Equipo de tienda». Si hay dos con ese nombre, pregúntame cuál. Resume los acuerdos de ayer en hora de Ciudad de México. Incluye responsable, fecha y hora del mensaje. Separa las propuestas sin confirmar. No envíes mensajes.", "Find the WhatsApp group called “Shop team”. If there are two groups with that name, ask me which one. Summarize yesterday’s decisions in Mexico City time. Include the person responsible and the date and time of each message. List unconfirmed proposals separately. Don’t send any messages."), tr("consulta", "prompt"))}
      <p>${tr("Sustituye el nombre por el de tu grupo. Pide la referencia del mensaje cuando una fecha sea ambigua. Si solo querías un resumen puntual, revoca el acceso en", "Replace the group name with yours. Ask for the source message if a date is unclear. If you only needed one summary, revoke access in")} <a href="/app/agentes">${tr("Agentes", "Agents")}</a>.</p>`,
    },
    {
      path: "/guias/whatsapp-codex",
      glyph: "wire",
      label: tr("WhatsApp con Codex", "WhatsApp with Codex"),
      summary: tr(
        "Configura el servidor MCP desde la terminal y prueba la conexión sin compartir claves.",
        "Set up the MCP server in your terminal and test the connection without sharing keys.",
      ),
      title: tr(
        "¿Cómo conectar WhatsApp a Codex por MCP?",
        "How do I connect WhatsApp to Codex via MCP?",
      ),
      description: tr(
        "Añade el servidor remoto de Essoria a Codex y autoriza tus números desde el navegador. OAuth permite elegir el acceso sin pegar claves en el chat.",
        "Add Essoria’s remote server to Codex and authorize your numbers in a browser. OAuth lets you choose access without pasting keys into the chat.",
      ),
      body: `<h2>${tr("Configura el servidor en Codex CLI", "Set up the server in Codex CLI")}</h2>
      <p>${tr("Necesitas Codex CLI instalado, una cuenta de Essoria y al menos una", "You need Codex CLI installed, an Essoria account and at least one")} <a href="/docs">${tr("conexión vinculada", "linked connection")}</a>${tr(". El servidor se ejecuta en Essoria. Puedes cerrar la terminal cuando termines la consulta.", ". The server runs on Essoria. You can close your terminal after your query.")}</p>
      ${qrNotice}
      <p>${tr("Si aún no tienes una entrada llamada Essoria, ejecuta este comando en tu terminal.", "If you don’t already have an entry named Essoria, run this command in your terminal.")}</p>
      ${copy("codex mcp add essoria --url https://essoria.app/mcp", tr("comando", "command"))}
      <p>${tr("En el navegador, entra en Essoria y selecciona las líneas necesarias. Empieza con el envío desactivado. Si Codex ya tiene la entrada y necesitas iniciar sesión o cambiar los permisos, usa el nombre con el que la guardaste.", "Sign in to Essoria in your browser and select the numbers you need. Start with sending off. If Codex already has the entry and you need to sign in or change permissions, use the name you saved it under.")}</p>
      ${copy("codex mcp login essoria", tr("comando de acceso", "sign-in command"))}
      <h2>${tr("Verifica el acceso con una consulta pequeña", "Verify access with a small query")}</h2>
      <p>${tr("Comprueba la entrada con", "Check the entry with")} <code>codex mcp list</code>${tr(". Abre un chat nuevo en Codex y pide una consulta que puedas comprobar en el teléfono.", ". Open a new chat in Codex and ask a question you can verify on your phone.")}</p>
      ${copy(tr("Usa essoria_search para listar mis cuentas autorizadas. En WhatsApp por QR busca «pedido» y devuelve hasta cinco coincidencias con fecha, cuenta y chat, sin el texto del mensaje. No descargues archivos ni envíes nada.", "Use essoria_search to list my authorized accounts. Search WhatsApp QR for “order” and return up to five matches with the date, account and chat. Omit message text. Don’t download files or send anything."), tr("consulta", "prompt"))}
      <p>${tr("El agente puede pasar estos filtros a", "Your agent can pass these filters to")} <code>essoria_search</code> ${tr("para acotar el resultado. Cada campo", "to narrow the results. Each")} <code>via</code> ${tr("apunta a una posición en", "field points to a position in")} <code>sources</code>${tr(", empezando en cero.", ", starting at zero.")}</p>
      <p class="guide-value"><code>{"target": "messages", "kind": "qr", "query": "${tr("pedido", "order")}", "preview": 0, "limit": 5}</code></p>
      <h2>${tr("Si falta una cuenta", "If an account is missing")}</h2>
      <p>${tr("Revisa la lista de conexiones autorizadas. Al renovar, selecciona también las que quieras conservar.", "Check the list of authorized connections. When renewing access, include the connections you want to keep.")} <code>whatsapp_account_list</code> ${tr("muestra el estado de los números QR.", "shows the status of QR numbers.")} <code>meta_channel_list</code> ${tr("requiere autorización de los canales oficiales en prueba privada. Consulta el", "requires access to official channels in private testing. See the")} <a href="https://github.com/kaizentrick/essoria-connect/blob/main/docs/mcp.md">${tr("catálogo de herramientas MCP", "MCP tool catalog")}</a> ${tr("para abrir un resultado específico.", "to open a specific result.")}</p>`,
    },
    {
      path: "/guias/buscar-mensajes-whatsapp",
      glyph: "list",
      label: tr("Buscar mensajes y archivos", "Search messages and files"),
      summary: tr(
        "Encuentra un pedido o un PDF aunque no recuerdes quién lo envió.",
        "Find an order or PDF even if you can’t remember who sent it.",
      ),
      title: tr(
        "¿Cómo encontrar un PDF o un pedido en WhatsApp?",
        "How can I find a PDF or an order in WhatsApp?",
      ),
      description: tr(
        "Con Essoria puedes buscar en los chats sincronizados de varios números. Empieza por la fecha o el tipo de archivo y abre solo los resultados que reconozcas.",
        "With Essoria you can search synced chats across several numbers. Start with a date or file type and open only the results you recognize.",
      ),
      body: `<h2>${tr("Si olvidaste quién te mandó el PDF", "If you forgot who sent the PDF")}</h2>
      <p>${tr("Acota la búsqueda a los documentos recibidos en el periodo que recuerdes. Si conoces el nombre del chat o la línea, inclúyelos. El filtro de documentos usa el tipo de archivo. Para buscar dentro de un PDF, primero tendrás que abrirlo con un cliente compatible.", "Narrow your search to documents received around the date you remember. Include the chat name or number if you know it. The document filter uses the file type. To search inside a PDF, open it in a compatible client first.")}</p>
      ${copy(tr("Busca documentos que recibí por WhatsApp esta semana. Muéstrame los cinco más recientes con la cuenta, la fecha y el chat. Espera a que elija uno antes de abrirlo.", "Find documents I received on WhatsApp this week. Show me the five most recent ones with the account, date and chat. Wait for me to choose one before opening it."), tr("consulta", "prompt"))}
      <p>${tr("El agente puede aplicar", "Your agent can use")} <code>media: "document"</code> ${tr("y", "and")} <code>fromMe: false</code> ${tr("en", "in")} <code>essoria_search</code>${tr(". También puede filtrar fotos, audios o videos. La descarga depende de que el archivo siga disponible y el cliente pueda abrirlo.", ". It can also filter photos, audio or videos. Downloads depend on whether the file is still available and your client can open it.")}</p>
      <h2>${tr("Si recuerdas una palabra del pedido", "If you remember a word from the order")}</h2>
      ${copy(tr("Busca «anticipo» en mis dos líneas de WhatsApp. Agrupa las coincidencias por número y chat. Enséñame primero cinco resultados con un fragmento corto. No envíes respuestas.", "Search both of my WhatsApp numbers for “deposit”. Group matches by number and chat. Show me five results first, each with a short excerpt. Don’t send any replies."), tr("consulta", "prompt"))}
      <p>${tr("Las vistas previas de búsqueda no marcan los mensajes como leídos. Al abrir el mensaje completo se respeta la opción", "Search previews don’t mark messages as read. Opening a full message respects the")} <strong>${tr("Confirmaciones de lectura", "Read receipts")}</strong> ${tr("de cada", "setting for each")} <a href="/app/conexiones">${tr("instancia", "instance")}</a>.</p>
      <h2>${tr("Si el mensaje aparece en el teléfono y aquí falta", "If you see a message on your phone but it’s missing here")}</h2>
      <p>${tr("Primero confirma que el agente ve la línea correcta. Si el chat es reciente, revisa la conexión y espera a que termine la sincronización. Los mensajes antiguos dependen de lo que WhatsApp comparta al vincular. Prueba otra palabra y comprueba el original en el teléfono antes de concluir que nunca llegó.", "First, check that your agent can access the right number. For a recent chat, check the connection and wait for sync to finish. Older messages depend on what WhatsApp shared when you linked the device. Try another keyword and check your phone before concluding a message never arrived.")}</p>
      <p>${tr("Si solo necesitas consultar un archivo una vez, puedes buscarlo directamente en WhatsApp. Para varias líneas consulta", "For a one-time file search, you can also use WhatsApp directly. If you use multiple numbers, see")} <a href="/guias/dos-numeros-whatsapp">${tr("cuánto cuestan dos números", "how much two numbers cost")}</a>.</p>`,
    },
    {
      path: "/guias/dos-numeros-whatsapp",
      glyph: "stack",
      label: tr("Dos números y un solo agente", "Two numbers, one agent"),
      summary: tr(
        "Organiza tus líneas y separa los permisos de ventas y soporte.",
        "Organize your numbers and separate sales and support permissions.",
      ),
      title: tr(
        "¿Cuánto cuesta conectar dos números de WhatsApp a una IA?",
        "How much does it cost to connect two WhatsApp numbers to an AI agent?",
      ),
      description: welcomeOffer(state)
        ? tr(
            "Comparte los créditos de tu invitación entre dos números de WhatsApp y separa los permisos de ventas y soporte.",
            "Share invitation credits across two WhatsApp numbers while keeping sales and support permissions separate.",
          )
        : state.messagePricing
          ? tr(
              "Conecta dos números con una recarga y comparte los envíos entre ventas y soporte.",
              "Connect two numbers with one top-up and share the balance between sales and support.",
            )
          : `${tr("Dos números por QR en Essoria suman", "Two WhatsApp QR numbers on Essoria cost")} ${amountLabel(2)} ${tr("al mes. La primera línea cuesta", "per month. The first number costs")} ${amountLabel()} ${tr("y la segunda", "and the second")} ${money(plan.extraPrice)}${tr(". Tu proveedor de IA se paga aparte.", ". Your AI provider bills you separately.")}`,
      body: `${state.paidPlan ? "" : `<p>${tr("Estos precios son informativos. Los cobros están desactivados en esta instalación.", "These prices are for reference. Payments are disabled on this installation.")}</p>`}
      ${
        welcomeOffer(state)
          ? `<h2>${tr("Comparte tu saldo", "Share your balance")}</h2><p>${tr("Al crear tu cuenta con esta invitación recibes", "When you verify a new account with this invitation, you get")} ${welcomeAmount} ${tr("créditos. Puedes conectar ambos números si hay cupo. Si Ventas envía 120 mensajes y Soporte 80, entre los dos usan 200 créditos. Recibir y consultar mensajes es gratis.", "credits. You can link both numbers if space is available. If Sales sends 120 messages and Support sends 80, they use 200 credits together. Reading and receiving messages is free.")}</p>`
          : state.messagePricing
            ? `<h2>${tr("Comparte una recarga", "Share a top-up")}</h2><p>${tr("El plan gratis incluye un WhatsApp. Para usar dos números a la vez, comprueba el cupo y compra una recarga en Mi cuenta. Si compras 500 envíos y Ventas usa 120 y Soporte 80, quedan 300 entre ambos. Recibir y consultar mensajes no consume saldo.", "The free plan includes one WhatsApp number. To use two at once, check availability and top up in My account. If you buy 500 sends and Sales uses 120 while Support uses 80, you have 300 left to share. Reading and receiving messages is free.")}</p>`
            : `<h2>${tr("Calcula el costo mensual", "Calculate your monthly cost")}</h2>
      <p>${tr("Una instancia permite vincular un número. Los importes se expresan en dólares estadounidenses y se suman en una sola suscripción por empresa.", "Each instance lets you link one number. All prices are in US dollars, billed under a single subscription per business.")}</p>
      <table><caption>Plan ${plan.name} ${tr("por mes", "per month")}</caption><thead><tr><th scope="col">${tr("Números por QR", "QR numbers")}</th><th scope="col">${tr("Total mensual", "Monthly total")}</th></tr></thead><tbody>${[1, 2, 3, 5].map((n) => `<tr><th scope="row">${n}</th><td>${amountLabel(n)}</td></tr>`).join("")}</tbody></table>
      <p>${state.signupOpen ? `${tr("La prueba de", "The free trial lasts")} ${trialDays(state.trialRef)} ${tr("días sin tarjeta incluye un número por QR sin tope mensual de envíos. Puedes enviar hasta", "days and includes one QR number with no monthly sending limit. No card required. You can send up to")} ${plan.qrHourlyRequests} ${tr("por hora, con al menos", "per hour, with at least")} ${plan.qrIntervalSeconds} ${tr("segundos entre envíos. Para tener dos líneas a la vez necesitas un plan de pago y cupo disponible.", "seconds between sends. To use two numbers at once, you need a paid plan and available space.")}` : tr("El registro está limitado a cuentas con acceso.", "Registration is limited to approved accounts.")}</p>`
      }
      <h2>${tr("Separa ventas de soporte", "Separate sales and support")}</h2>
      <p>${tr("En Instancias, asigna un nombre distinto a cada línea. Al autorizar tu agente elige ambas para buscar en las dos, o elige solo Ventas para limitar su acceso. El permiso de envío por QR se aplica al conjunto de líneas elegidas en esa autorización. Para que un agente lea ambas y otro solo responda en Ventas, crea dos autorizaciones con esos permisos.", "In Instances, give each number a different name. When authorizing your agent, select both numbers to search across them, or choose just Sales to limit access. QR sending permission applies to all numbers in that authorization. To let one agent read both and another reply only from Sales, create two authorizations with those permissions.")}</p>
      <p>${tr("Si cambias de teléfono puedes reutilizar la instancia.", "If you change phones, you can reuse the instance.")} ${state.messagePricing ? tr("Tu saldo está asociado a la cuenta y se conserva al retirar un teléfono.", "Your balance belongs to your account and stays there when you remove a phone.") : tr("Si dejas de necesitar la segunda línea, reduce también la cantidad contratada en Mi cuenta. Quitar el teléfono por sí solo mantiene el precio.", "If you no longer need the second number, reduce your subscription quantity in My account too. Removing the phone alone won’t change your bill.")}</p>
      ${qrNotice}
      <p><a href="/precios">${tr("Consulta los precios y los límites de envío", "Check prices and sending limits")}</a>.</p>`,
    },
    {
      path: "/guias/whatsapp-qr-o-api",
      glyph: "shield",
      label: tr("QR y API oficial", "QR and the official API"),
      updated: "2026-12-30",
      summary: tr(
        "Compara el historial, los permisos y los riesgos antes de vincular tu negocio.",
        "Compare history, permissions and risks before connecting your business.",
      ),
      title: tr(
        "¿WhatsApp por QR o la API oficial para tu negocio?",
        "Should my business use WhatsApp via QR or the official API?",
      ),
      description: tr(
        "Si tu negocio depende del número, prioriza WhatsApp Business Platform. El QR usa un cliente no oficial.",
        "If your business depends on the number, prioritize WhatsApp Business Platform. QR linking uses an unofficial client.",
      ),
      body: `<h2>${tr("Qué cambia al vincular tu número", "What changes when you link your number")}</h2>
      <p>${tr("Con el QR, Essoria se conecta como dispositivo vinculado mediante Baileys. Las", "With QR, Essoria connects as a linked device through Baileys. The")} <a href="https://www.whatsapp.com/legal/messaging-guidelines?lang=${tr("es_LA", "en_US")}">${tr("normas de WhatsApp", "WhatsApp messaging guidelines")}</a> ${tr("prohíben los clientes no oficiales. Existe riesgo de restricciones o suspensión, incluso si empiezas con permisos de lectura.", "prohibit unofficial clients. Your number could be restricted or suspended even if you start with read-only access.")}</p>
      <p>${tr("La API oficial requiere activos de empresa y permisos de Meta. La disponibilidad de Instagram profesional, Messenger de Facebook y WhatsApp Business Platform depende de los permisos de tu cuenta.", "The official API requires business assets and Meta permissions. Access to professional Instagram, Facebook Messenger and WhatsApp Business Platform depends on your account permissions.")}</p>
      <h2>${tr("Historial y archivos", "History and files")}</h2>
      <p><strong>QR.</strong> ${tr("El agente puede consultar grupos y chats que WhatsApp sincronice. Un dispositivo conectado puede tener un historial parcial. Los archivos anteriores pueden haber caducado.", "Your agent can access the groups and chats WhatsApp syncs. A linked device may have only part of the history. Older files may have expired.")}</p>
      <p><strong>${tr("API oficial.", "Official API.")}</strong> ${tr("La bandeja de Essoria conserva mensajes hasta 30 días. En WhatsApp Business el historial previo depende de que la aplicación lo comparta. No cuentes con importar todas las conversaciones de tu teléfono.", "The Essoria inbox retains messages for up to 30 days. Earlier WhatsApp Business history depends on what the app shares. Don’t assume you can import every conversation on your phone.")}</p>
      <h2>${tr("Responder a un cliente", "Replying to a customer")}</h2>
      <p>${tr("En QR el envío exige un permiso adicional. Essoria limita cada número a", "Sending via QR requires extra permission. Essoria limits each number to")} ${plan.qrHourlyRequests} ${tr("solicitudes por hora con al menos", "requests per hour with at least")} ${plan.qrIntervalSeconds} ${tr("segundos entre envíos. No se permiten campañas masivas.", "seconds between sends. Bulk campaigns aren’t allowed.")}</p>
      <p>${tr("Por la vía oficial se aplican las", "The official API is subject to the")} <a href="https://business.whatsapp.com/policy">${tr("políticas de mensajería de WhatsApp Business", "WhatsApp Business Messaging Policy")}</a>${tr(". Para responder desde el agente necesitas permiso y una ventana de respuesta abierta. Las tarifas de Meta se calculan por separado.", ". Replying through your agent requires permission and an open reply window. Meta fees are separate.")}</p>
      <h2>${tr("¿Puedo usar IA para atender pedidos en México?", "Can I use AI to handle orders in Mexico?")}</h2>
      <p>${tr("Una tienda puede usar un proveedor de IA para preparar respuestas sobre sus pedidos si cumple las", "A store can use an AI provider to draft replies about orders if it follows the")} <a href="https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform">${tr("condiciones de WhatsApp Business, sección 4.7", "WhatsApp Business Terms, section 4.7")}</a>${tr(". Limita el acceso a esa finalidad y verifica que el proveedor no use los datos para entrenar o mejorar modelos compartidos.", ". Limit access to that purpose and check that your provider doesn’t use the data to train or improve shared models.")}</p>
      <p>${tr("Ofrecer al público un asistente de propósito general dentro de WhatsApp tiene restricciones adicionales. México no figura en la", "Offering the public a general-purpose assistant in WhatsApp carries additional restrictions. Mexico was not on the")} <a href="https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing/ai-providers">${tr("lista de mercados admitidos para ese uso", "list of supported markets for that use")}</a> ${tr("consultada en diciembre de 2026. Confirma con Meta cómo clasifica tu servicio antes de lanzarlo.", "when we checked in December 2026. Confirm how Meta classifies your service before launching it.")}</p>
      <h2>${tr("Si necesitas una integración oficial hoy", "If you need an official integration today")}</h2>
      <p>${tr("Revisa", "Check")} <a href="https://developers.facebook.com/docs/whatsapp/cloud-api/overview">${tr("Cloud API de Meta", "Meta’s Cloud API")}</a> ${tr("o un proveedor autorizado. Consulta el estado de cada canal en", "or an authorized provider. Check each channel’s status in")} <a href="/integraciones">${tr("Integraciones", "Integrations")}</a> ${tr("antes de contratar.", "before signing up.")}</p>`,
    },
  ] as const;
  return {
    "/guias": {
      title: tr(
        "Guías de WhatsApp con IA y MCP",
        "WhatsApp guides for AI and MCP",
      ),
      description: tr(
        "Busca mensajes y archivos de WhatsApp con tu agente de IA, consulta los precios y compara el QR con la API oficial de Meta.",
        "Search WhatsApp messages and files with your AI agent, check pricing and compare QR linking with Meta’s official API.",
      ),
      updated: "2026-12-30",
      body: `<div class="document-opening"><p class="eyebrow">${tr("Guías de Essoria", "Essoria guides")}</p><h1>${tr("WhatsApp con tu IA.", "WhatsApp with your AI.")}</h1><p class="lead">${tr("Elige tu agente o empieza por lo que quieres resolver con tus mensajes.", "Choose your agent or start with what you want to do with your messages.")}</p></div>
      <div class="catalog guide-index">${guides.map((g) => `<section><h2><a href="${g.path}">${icon(g.glyph)}${g.label}${icon("next")}</a></h2><p>${g.summary}</p></section>`).join("")}</div>
      <p class="guide-note"><a href="/agentes">${tr("Ver todos los agentes", "View all agents")}</a> · <a href="/docs">${tr("Guía de conexión", "Setup guide")}</a></p>`,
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
            body: `<article class="guide-article"><header><a class="text-link" href="/guias">${tr("Guías de Essoria", "Essoria guides")}</a><h1>${g.title}</h1><p class="lead">${g.description}</p>
      <p class="guide-date">${tr("Actualizado el", "Updated")} <time datetime="${updated}">${new Date(updated).toLocaleDateString(tr("es-MX", "en-US"), { dateStyle: "long", timeZone: "UTC" })}</time></p></header>
      <div class="reading-copy">${g.body}</div>
      <footer><a class="text-link" href="/guias">${tr("Ver todas las guías", "View all guides")} ${icon("next")}</a>${startLink(state, "compact")}</footer></article>`,
          },
        ];
      }),
    ),
  };
}
