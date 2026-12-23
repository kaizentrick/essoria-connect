# Acceso y bandeja empresarial

El servicio carga los archivos opcionales de `WA_DATA_DIR/providers` una vez al iniciar. El directorio pertenece al usuario del servicio, con modo 0700 y archivos regulares de modo 0600. Mantén claves, cuentas, conversaciones y copias de seguridad fuera de Git. Para probar usa un directorio de datos desechable y el transporte de pruebas. Nunca inicies otro escritor sobre la instalación activa.

| Archivo privado | Campos | Uso |
| --- | --- | --- |
| `mail.json` | `user`, `pass` | Buzón Purelymail y credencial de aplicación solo SMTP. El host queda fijado a `smtp.purelymail.com` con TLS en 465. |
| `google.json` | `clientId`, `clientSecret` | Cliente web de Google con retorno al origen público en `/auth/google/callback`. Se solicitan `openid email`. |
| `meta.json` | `appId`, `appSecret`, `verifyToken`, `version`, `pagesConfigId`, `whatsappConfigId`, `existingConfigId`, `access` y `reviewers` | App del portafolio y configuraciones de Facebook Login for Business. La versión es la que admita la app en Graph. |

## Acceso a una cuenta

Con Purelymail el formulario de registro envía un enlace de un uso y 15 minutos de duración. Debe abrirse y confirmarse en la app. El GET por sí solo no modifica la cuenta. Este mecanismo también ofrece acceso sin contraseña y recuperación. Un cambio de contraseña cierra las sesiones anteriores y retira enlaces pendientes. Los clientes de Google pueden elegir una contraseña desde Mi cuenta. Para unir una identidad de Google a una cuenta existente, se exige una sesión de esa cuenta y que el correo verificado coincida.

`mail_outbox` permite comprobar los estados de entrega al servidor SMTP sin copiar direcciones o enlaces. Los trabajos confidenciales se cifran y retiran al terminar. Un envío incierto no se repite automáticamente. Comprueba recepción y autenticación del mensaje en el buzón de prueba antes de certificar entrega. La cola de soporte en `support_requests` es independiente.

## Canales de Meta

- `access` admite `closed`, `review` y `public`. El modo de revisión requiere una dirección de `reviewers` y acceso de cuenta vigente. `reviewPass` permite fijar para una dirección verificada `email` un plazo adicional de bandeja `through` en milisegundos UTC. Mantiene la autenticación, las autorizaciones y el aislamiento habituales. No concede propiedad, agentes, QR o facturación. Retira la excepción al cerrar la revisión. La aprobación, la publicación en Meta y la apertura en Essoria son pasos separados.
- Configura los retornos seguros `/auth/meta/callback` y `/app/whatsapp` y autoriza el origen exacto para el SDK en Meta. El SDK solo se carga en la pantalla de registro insertado. Las otras dos configuraciones usan acceso de usuario con intercambio del código en el servidor. `pagesConfigId` usa páginas con Instagram profesional vinculado. `existingConfigId` descubre cuentas empresariales de WhatsApp ya configuradas. `whatsappConfigId` inicia el registro insertado de Cloud API con acceso del sistema.
- Verifica `/api/meta/webhook` para los objetos `page`, `instagram` y `whatsapp_business_account`. Se recibe `messages` y en la página se pueden recibir también `message_deliveries` y `message_reads`. El servidor comprueba los bytes originales firmados antes de aceptar el evento. La app también necesita suscribirse a cada página o cuenta de WhatsApp elegida. La URL de baja es `/api/meta/deauthorize` y el callback de supresión es `/api/meta/deletion`. Las instrucciones públicas están en `/eliminacion-de-datos`.
- Solo aparecen conversaciones iniciadas en el canal tras conectarlo. El texto de la bandeja se guarda cifrado durante un máximo lógico de 30 días. El servicio depura los registros al iniciar y cada media hora. Las personas y los agentes autorizados responden con texto dentro de la ventana de atención. La reserva de cada envío evita repetir solicitudes inciertas. Los recibos no retroceden. El panel permite crear y consultar plantillas de servicio. Crear una plantilla no envía mensajes.
- Una conexión de Meta está separada de las instancias QR y de sus avisos. Solo se comparte con un agente si se selecciona el canal en OAuth con `meta:read`. Para responder se necesita también `meta:reply`. Al retirar un canal, el permiso no pasa a una vinculación futura. La vinculación QR conserva el carácter de dispositivo vinculado no oficial. Evita migraciones, alta de pagos o cambiar el número de un cliente durante las pruebas.
- Ante solicitudes de las autoridades aplica el [procedimiento de revisión y minimización](solicitudes-de-autoridades.md). El acceso de plataforma y los datos personales requieren autorización específica. Mantén separados servicio, correo y material de revisión.

## Verificación de una publicación

Ejecuta `npm test`, `npm run check` y `npm run audit:runtime`. Verifica la recuperación cifrada y las sesiones antes del cambio. Contrasta la revisión pública de `/health` y el estado de autenticación y cobros de `/api/app/config`. Prueba en cuentas controladas los enlaces, registro, retorno de Google, autorización de activos, entrada y respuesta por cada canal y creación de plantilla. Guarda únicamente evidencia de prueba con datos mínimos. Un estado local de prueba no acredita recepción ni aprobación del proveedor.

[Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect) · [Purelymail](https://support.purelymail.com/support/solutions/articles/159000430778-server-settings-imap-smtp-and-pop3) · [Webhooks de Instagram](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/webhooks-for-instagram) · [Registro insertado de WhatsApp](https://www.postman.com/meta/whatsapp-business-platform/documentation/du6gzjv/embedded-signup) · [Revisión de WhatsApp](https://developers.facebook.com/docs/whatsapp/solution-providers/app-review/sample-submission/)
