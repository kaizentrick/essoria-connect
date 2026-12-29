# Essoria

Conecta tu agente de IA con WhatsApp por QR y con tus bandejas autorizadas de Messenger, Instagram profesional y WhatsApp Business Platform. Vinculación mediante QR, teléfono disponible, cuentas separadas y MCP estándar. Web pública responsive en español, panel privado, identidad vectorial y composiciones HyperFrames editables para móvil y escritorio.

El transporte procede del [prototipo WhatsApp MCP](https://github.com/kaizentrick/whatsapp-mcp); **no depende de Evolution API**.

## Qué incluye

- Registro, acceso, prueba de siete días o 30 días con invitación de marca y eliminación de la cuenta.
- Una cuenta de empresa puede vincular varios números. En OAuth se seleccionan los números que cada agente puede leer y responder. El portal permite revocar cada conexión.
- `essoria_search` busca cuentas, chats, contactos y mensajes. Hay 21 herramientas para WhatsApp por QR y nueve para las bandejas oficiales de Meta. Permiten consultar el historial disponible, abrir y enviar fotos, audio, videos y documentos y comprobar el estado de un envío. El catálogo se filtra según los permisos.
- MCP 2026-07-28 en `/mcp`, compatibilidad con clientes anteriores, OAuth con PKCE y puente stdio. Cada agente recibe una autorización revocable.
- `/mcp/code` opcional: `search` + `execute` del SDK Code Mode de Cloudflare y un ejecutor QuickJS/WASM autoalojado. Conserva los permisos y la separación por cuenta.
- Avisos HTTPS opcionales por conexión para cada mensaje entrante, el primer mensaje de un chat o contactos elegidos. Para Grok se admite la firma Standard Webhooks. El receptor del agente determina si el aviso inicia una ejecución.
- Suscripción mensual de Stripe con Checkout, portal y webhooks firmados. La primera instancia QR cuesta USD 10 y cada adicional USD 7.50. La prueba sin tarjeta incluye un número y 100 envíos compartidos. El plan pagado incluye hasta cinco conexiones de agente, QR sin tope mensual con controles de frecuencia y 5,000 respuestas oficiales por empresa y ciclo cuando Meta habilite los canales. El modelo de IA se paga por separado. Las instalaciones nuevas mantienen los cobros cerrados por defecto.
- [Diagnóstico opcional de errores](docs/diagnostico.md) de la web y el servidor en Sentry y PostHog.
- Docker sin root, SQLite persistente, credenciales y registros originales cifrados, pruebas y CI.

WhatsApp QR usa Baileys y un dispositivo vinculado. **No es la API oficial de Meta ni coexistencia oficial de WhatsApp Business Platform.** El historial depende de lo que WhatsApp sincronice. La [bandeja empresarial](docs/identidad-y-canales.md) usa por separado las API de Meta para Messenger, Instagram profesional y WhatsApp Business Platform. Su disponibilidad requiere permisos de Meta y activación por el operador. No se incluye un modelo de IA.

## Web pública

La portada se genera en `src/home.ts` y las páginas en `src/website.ts`. El CSS y el movimiento de la web pública se cargan por separado del panel. Los archivos de marca están en `public/brand/essoria/v2`. Los originales se conservan en la carpeta superior.

En `/guias` se explican las conexiones con ChatGPT, Claude y Codex, la búsqueda de mensajes, el precio de varias líneas y los límites del QR frente a la API oficial. El índice y cada artículo se sirven en HTML y aparecen en el sitemap.

Con el registro cerrado, la llamada a la acción abre `/solicitar-acceso`. Reutiliza el formulario de contacto, requiere consentimiento y guarda la solicitud para revisión en **Soporte** de `/dashboard`. Esta acción no crea cuentas ni envía correos automáticos. Con el registro abierto, la llamada dirige a la prueba de siete días. Los cobros dependen por separado de la configuración descrita en [Facturación](docs/billing.md).

El panel se genera en `src/workspace.ts` y se actualiza desde `public/workspace.js`. En **Instancias** puedes buscar por nombre o teléfono, actualizar el estado y usar el lápiz del detalle para cambiar el nombre sin reconectar el dispositivo. **Agentes** muestra los permisos y permite revocarlos. **Conexiones** permite administrar los canales oficiales y abrir cada instancia QR. En **Mensajes** eliges una cuenta para consultar sus conversaciones disponibles. En los chats de WhatsApp QR puedes responder con texto y descargar adjuntos disponibles. Las plantillas son exclusivas de WhatsApp Business. En **Mi cuenta** puedes consultar el saldo y los ajustes de seguridad, elegir cuántas instancias contratar, gestionar pagos y cancelar la renovación. El **Dashboard** de administración se abre en `/dashboard` con la clave del operador.

Durante la prueba privada de Meta, `/acceso-meta` recoge un correo y el consentimiento. En **Dashboard → Soporte → Acceso temprano a Meta** puedes revisar las solicitudes. La invitación a la prueba se gestiona por separado. En **Usuarios** puedes consultar la última [copia diaria en R2](docs/deployment.md#recuperación-local-y-r2) si está configurada.

## Invitaciones de marca

Con el registro abierto, habilita `ESSORIA_TRIAL_PARTNERS=kaizentrick` en el servidor para ofrecer 30 días en total a nuevas cuentas desde `/registro?ref=kaizentrick`. Para varias marcas, separa los códigos por comas. Cada código admite de 1 a 40 caracteres entre letras minúsculas ASCII, dígitos y guiones. Debe empezar por una letra o un dígito. Si omites la variable o el enlace no contiene un código válido se ofrece la prueba normal de siete días.

En **Dashboard → Usuarios**, busca `ref=kaizentrick` para contar solo las altas de esa marca. Revisa **Enlace de registro** en cada ficha. El código identifica el enlace utilizado, incluso si alguien lo reenvía. No acredita visitas al sitio de la marca. La promoción no se acumula, no modifica cuentas existentes y mantiene un número QR, 100 solicitudes de envío en total y cero cobros automáticos. Al deshabilitar una marca se conservan los plazos ya concedidos.

## Ejecutar en tu servidor

Requiere Node 24 o posterior, disco local persistente y un solo proceso propietario de las sesiones.

```sh
npm ci
npm run build
WA_DATA_DIR=./data npm run init
WA_DATA_DIR=./data WA_PUBLIC_URL=http://127.0.0.1:8787 ESSORIA_SIGNUP_OPEN=true npm start
```

Regístrate y abre **Instancias** para crear una conexión de WhatsApp. Escanea su QR desde el teléfono. En **Agentes**, elige tu cliente y sigue sus instrucciones OAuth.

Docker:

```sh
cp .env.example .env
# Configura el origen HTTPS y el registro en .env.
docker compose up -d --build
```

El puerto se publica solo en loopback. Configura tu túnel o proxy para la totalidad del origen, incluidos OAuth y `/mcp/code`. No elimines el volumen al actualizar.

## Conectar un agente

Para conectar un agente usa la guía de **Agentes**. En OAuth elige las instancias QR o los canales oficiales que podrá consultar y la duración del acceso. Puedes marcar **Todas las conexiones actuales**. La consulta de historial previo disponible en Meta, las respuestas de Meta y el envío por QR se habilitan por separado. Para añadir canales, vuelve a autorizar al agente y selecciona todos los que quieras conservar. Las conexiones previas no reciben permisos nuevos. Consulta [los ejemplos de uso](docs/mcp.md).

En **Mi cuenta** elige el tema claro, oscuro o del sistema. El historial de interrupciones se consulta en **Avisos**. Puedes activar el correo si una sesión necesita vincularse de nuevo. Las interrupciones transitorias solo se registran. Consulta el alcance de [los registros técnicos](docs/diagnostico.md).

Un cliente exclusivamente stdio puede ejecutar:

```sh
WA_SERVER_URL=https://TU-DOMINIO WA_CLIENT_TOKEN_FILE=/ruta/privada/agente.token node dist/cli.js stdio
```

El puente exige una clave explícita y no selecciona automáticamente la del operador. El protocolo MCP permite clientes de distintos proveedores; la compatibilidad concreta depende del transporte y autenticación admitidos por cada cliente. No hay un acuerdo o certificación implícitos con las marcas mostradas.

Usa un `requestId` nuevo para cada envío intencional; reutiliza el mismo para consultar/reintentar esa misma operación. Un resultado incierto no se vuelve a enviar automáticamente. Un socket conectado o una aceptación de envío no demuestran entrega: consulta los recibos.

## Verificar

```sh
npm test
npm run check
npm run audit:runtime
npm run smoke:qr
```

`smoke:qr` abre una sesión temporal, confirma que recibe un QR y la elimina sin enviar mensajes ni imprimir el QR. Las pruebas automáticas de envío usan un transporte sintético. La aceptación real exige vincular teléfonos, comprobar recepción en ambos sentidos, recibos y persistencia tras reiniciar; no debe confundirse con esas pruebas.

La web respeta la preferencia de movimiento reducido. `node scripts/brand-night.mjs` genera las variantes de Essoria para fondos claros y oscuros desde los trazos oficiales. El sitio utiliza los logotipos de las plataformas sin modificar. Su procedencia está en `public/platforms/provenance.json`.

## Documentación

- [Despliegue, seguridad operativa y recuperación](docs/deployment.md)
- [MCP, permisos y herramientas](docs/mcp.md)
- [Code Mode: arquitectura, límites y comparación](docs/codemode.md)
- [Preparación de Stripe y apertura comercial](docs/billing.md)
- [Roadmap y condiciones de migración](docs/ROADMAP.md)

Licencia GPL-3.0-only para este código. Consulta `NOTICE` y las licencias de dependencias/recursos. Las marcas pertenecen a sus titulares.
