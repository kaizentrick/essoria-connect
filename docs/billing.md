# Facturación de Essoria

## Envíos y recargas

Con `ESSORIA_MESSAGE_PRICING=true`, los clientes de la modalidad gratuita pueden enviar 50 mensajes en total cada mes. El contador se renueva el día 1 a las 00:00 UTC sin arrastrar sobrantes. Se permite una cuenta de WhatsApp en total, mediante QR o Cloud, una página de Facebook y una cuenta profesional de Instagram. Los permisos y el acceso a Meta siguen siendo independientes del saldo.

| Envíos de la recarga | Pago único en USD |
| ---: | ---: |
| 500 | 6 |
| 1,000 | 10 |
| 3,000 | 24 |
| 10,000 | 69 |

La primera compra confirmada cambia la cuenta a prepago. Las recargas se suman sin caducidad. Solo el plan gratis recibe 50 envíos por mes. La compra permite conectar más cuentas según disponibilidad. Cada QR conserva los límites de frecuencia y el cupo global de la instalación.

Al quedar 100 o 50 envíos confirmados se avisa al titular por correo. El último envío aceptado activa un plazo de 15 días. Se avisa al llegar a cero y 72 horas antes de vencer. Una recarga cancela los avisos pendientes y restablece los envíos. Durante el plazo se pueden recibir y leer mensajes en todas las cuentas.

Si vence el plazo, se conservan las conexiones elegidas en Mi cuenta o las mostradas por defecto, una por canal. Se desconectan las demás y se retira el acceso de los agentes a esas conexiones. El titular puede consultar los mensajes guardados dentro del plazo de conservación habitual. Los 50 envíos gratuitos comienzan el primer día del mes siguiente al cambio, a las 00:00 UTC.

El portal y los agentes reservan una unidad antes del envío dentro de la misma transacción que registra la operación. El contador se confirma al aceptar el mensaje el transporte o con un acuse posterior válido. La entrega y la lectura no generan cargos adicionales. Una consulta, una recepción, un error o un reintento con la misma referencia tampoco. Ante una respuesta incierta consulta el estado antes de reintentar. Los débitos se asocian a la empresa y se conservan aunque quite el número.

El servidor valida el paquete de `src/plan.ts` y abre Checkout con `mode=payment`. El acceso comercial sigue requiriendo `ESSORIA_COMMERCIAL_READY=true`, cuenta verificada, credencial de Stripe y firma del webhook. Checkout solo identifica un pedido local. Para acreditarlo se consulta a Stripe y se verifica cliente, entorno, moneda, total y pago capturado. La firma del webhook, el registro de eventos y la unicidad de sesión e intento protegen contra repeticiones. Reembolsos y disputas ajustan la recarga afectada. El retorno del navegador solicita una verificación independiente.

Los propietarios y los períodos vigentes conservan sus beneficios. Esta modalidad cierra la venta de suscripciones nuevas y los cambios de cantidad, con gestión y cancelación de contratos anteriores. Los códigos de registro conservan la atribución. No se ofrecen períodos de prueba nuevos.

### Invitaciones de bienvenida

Con registro, correo y precios por mensaje habilitados, añade a `ESSORIA_TRIAL_PARTNERS` solo los códigos que quieras activar. La página `/invitacion` usa `essoria-invitacion`, `?via=facebook` usa `essoria-grupos` y `?via=messenger` usa `essoria-messenger`. Sin un código activo, vuelve al registro normal. Las invitaciones no habilitan el registro cerrado.

El registro de KaizenTrick (`/registro?ref=kaizentrick`) y Linktree (`/linktree`, código `essoria-linktree`) ofrecen el mismo saldo al activar sus códigos. Los perfiles usan `/linktree?via=facebook`, `linkedin`, `instagram` o `tiktok` con el código `essoria-` seguido del canal. Así se distinguen la página de Facebook (`essoria-facebook`) y los comentarios en grupos (`essoria-grupos`). Los demás códigos de marca solo identifican el enlace de registro. El alta sin invitación da 50 envíos mensuales.

La cuenta nueva verificada por correo o Google recibe una sola vez 1,000 envíos compartidos, sin fecha de caducidad ni cobro. El saldo utiliza las reglas de prepago, incluida la gracia de 15 días al agotarse. Los canjes se registran aparte de las compras. Se conserva una huella protegida del correo y, si corresponde, otra de la identidad de Google para evitar un segundo canje tras borrar la cuenta. Retira las huellas sin cuenta al cerrar la promoción definitivamente. Esto no distingue a una persona con varios correos independientes.

Para detener nuevos canjes, retira los códigos del entorno y mantén el precio por mensaje. Después del primer canje, conserva una versión compatible con `invitation_credits`. Una versión anterior a esa tabla ignoraría el saldo regalado pero contaría los envíos consumidos.

## Modalidad anterior por instancia

Las siguientes reglas económicas son para instalaciones con `ESSORIA_MESSAGE_PRICING=false` y suscripciones anteriores. Las variables de cuenta, la validación de marca, el entorno y la ruta de notificaciones son comunes.

La empresa contrata una sola suscripción mensual. El precio final se muestra en dólares estadounidenses. La primera instancia cuesta USD 10 y cada adicional USD 7.50. Las instalaciones nuevas arrancan con los cobros cerrados.

| Instancias QR | Mensualidad |
| ---: | ---: |
| 1 | USD 10 |
| 2 | USD 17.50 |
| 3 | USD 25 |
| 5 | USD 40 |
| 10 | USD 77.50 |

## Acceso y consumo

- La prueba comienza al crear la cuenta y dura siete días, o 30 días en total con un enlace de marca habilitado. No requiere tarjeta ni se renueva automáticamente. Incluye una instancia QR con la misma capacidad de envío que una de pago.
- La primera compra requiere confirmación en Stripe Checkout. Al activarse el pago termina la prueba y comienza el período mensual de la empresa.
- Cada instancia admite un número QR. La prueba y el plan de pago permiten envíos por QR sin tope mensual, con un intervalo mínimo de 3 segundos y hasta 120 solicitudes en una hora móvil por número. Texto y archivos comparten el ritmo. Un envío rechazado por frecuencia no se pone en cola. La vinculación QR es no oficial, puede sufrir restricciones y no admite campañas masivas.
- Hasta cinco conexiones de agente por empresa. Una conexión puede acceder a varios números seleccionados. Volver a autorizar el mismo cliente sustituye su autorización anterior.
- Cuando el operador y Meta habiliten los canales oficiales, se podrán vincular los activos autorizados sin ocupar plazas QR. WhatsApp Business Platform, Instagram y Messenger comparten 5,000 respuestas por empresa durante la prueba y otras 5,000 en cada ciclo pagado, aunque cambie la cantidad de instancias. Los envíos por QR se cuentan por separado. Se exige una conversación entrante y una ventana de respuesta vigente. La revisión de Meta conserva su propio control de acceso.
- Cuentan las solicitudes únicas admitidas por Essoria, incluso las de resultado incierto. Una lectura, recepción, validación fallida o repetición de la misma solicitud no consume una segunda unidad. Al agotar el saldo se pausa el envío correspondiente sin recargos. Ante un resultado incierto, revisa el estado antes de reintentar. Los servicios externos de IA y mensajería oficial pueden tener sus propias tarifas.
- Eliminar un número libera espacio para otro y conserva el consumo acumulado. Para reducir la suscripción hay que retirar primero las instancias sobrantes y luego confirmar la cantidad en Stripe. Stripe calcula el ajuste proporcional y puede aplicar un saldo a favor a las próximas facturas. Cancelar la renovación conserva el acceso hasta el fin del período pagado. Eliminar la cuenta cancela inmediatamente la suscripción antes de borrar sus datos locales.
- Al vencer el acceso se pausan las sesiones QR sin cerrar la sesión en el teléfono. El servicio respeta las pausas manuales. Los propietarios ya autorizados conservan su acceso permanente y el medidor histórico independiente.

## Consentimiento y avisos de renovación

Essoria muestra las instancias y el total mensual. El servidor comprueba cantidad, importe, moneda y el período vigente. Stripe Checkout presenta la autorización del cobro mensual junto al botón de suscripción. El portal de Stripe confirma los cambios de cantidad y sus ajustes. Abrir una sesión o regresar al sitio no activa el plan. Se conserva el histórico de `billing_consents` sin registrar nuevas aceptaciones locales.

En la cuenta de producción de Stripe, en **Billing → Suscripciones y correos**, configura el aviso de próxima renovación para **7 días antes**. Comprueba el ajuste al cambiar de cuenta o proveedor. Stripe gestiona los avisos de las suscripciones elegibles. Consulta su [documentación de correos](https://docs.stripe.com/billing/revenue-recovery/customer-emails) y comprueba el historial del cliente antes de confirmar un envío.

## Reservas de números QR

Cuando se configura un presupuesto QR, Essoria calcula por empresa cuántas plazas ocupan las conexiones en uso o vinculadas con acceso vigente, cuántas requiere la suscripción y cuántas se reservaron durante el pago. Toma la mayor de las tres cantidades y suma los resultados de todas las empresas. Así una prueba con un QR que pasa a un plan de cinco consume cinco plazas en total. Las instancias contratadas conservan su espacio aunque todavía no se haya escaneado el código.

Una única transacción comprueba las plazas disponibles y las aparta antes de entregar el enlace. En instalaciones con presupuesto, las nuevas sesiones de [Stripe Checkout](https://docs.stripe.com/api/checkout/sessions/create) vencen a los 35 minutos. Un evento firmado o la lectura del estado vencido en Stripe permite recuperar el espacio. Si falta el evento, el servidor consulta por turnos una sesión atrasada por minuto. Un intento sin enlace guardado deja de reservar tras 36 minutos.

Al solicitar un aumento en el [portal del cliente](https://docs.stripe.com/customer-management), se reserva durante 24 horas la mayor cantidad solicitada o hasta que se confirme esa cantidad. Un error al generar el enlace revierte la nueva reserva. Solo la verificación del pago concede acceso. Una suscripción pendiente de cobro o en disputa mantiene el espacio hasta que se resuelva. Con el cupo completo se conserva la gestión de pagos, la reducción de instancias elegibles y la cancelación.

## Configuración en el servidor

Usa una cuenta de Stripe exclusiva de Essoria. El servidor verifica la cuenta, el dominio HTTPS de la marca, el importe y, para suscripciones, el producto y el precio recurrente. En producción comprueba que Stripe permita cobros y depósitos. Mantén los secretos en la configuración privada del servidor, fuera de Git, del navegador y de los registros.

| Variable | Función |
| --- | --- |
| `ESSORIA_MESSAGE_PRICING` | Activa envíos por saldo. El valor inicial es falso. |
| `ESSORIA_STRIPE_ACCOUNT_ID` | Identidad de la cuenta de Essoria del modo elegido |
| `ESSORIA_STRIPE_PRICE_ID` | Precio mensual graduado en USD para **Essoria Inicio** |
| `ESSORIA_STRIPE_PORTAL_ID` | Portal de gestión, facturas, método de pago y cancelación a fin de período |
| `ESSORIA_STRIPE_CHANGES_ID` | Configuración separada para revisar y confirmar cambios de cantidad |
| `ESSORIA_STRIPE_SECRET_KEY` | Clave restringida del servidor para la misma cuenta |
| `ESSORIA_STRIPE_WEBHOOK_SECRET` | Firma del destino correspondiente a la misma cuenta y modo |
| `ESSORIA_COMMERCIAL_READY` | Permitir compras y cambios de cantidad únicamente con `true` |
| `ESSORIA_SIGNUP_OPEN` | Abrir el registro de nuevos clientes de forma independiente |
| `ESSORIA_TRIAL_PARTNERS` | Códigos de atribución e invitaciones habilitados, separados por comas. Vacío por defecto |

Reserva el prefijo `essoria-` para invitaciones propias. Cada código requiere habilitación explícita. Por ejemplo, `/registro?ref=essoria-facebook` permite filtrar por `ref=essoria-facebook` en Usuarios. Si se reenvía el enlace, se conserva el código original. El dato identifica la invitación utilizada, sin verificar la red de procedencia.

La página `/linktree` usa `essoria-linktree` para las visitas directas. Para los perfiles usa `/linktree?via=facebook`, `?via=linkedin`, `?via=instagram` o `?via=tiktok`. Habilita solo las fuentes que uses. El botón de registro conserva la invitación al pasar por el producto, la guía de agentes o contacto. No se guarda una cookie de atribución.

La clave de la aplicación necesita escribir clientes, sesiones de Checkout, suscripciones y portal. Requiere leer la cuenta, productos, precios, facturas y pagos de factura, cargos y Payment Intents. No necesita emitir reembolsos, editar datos bancarios ni iniciar transferencias. Limita el modo de pruebas a una instalación de loopback con datos aislados.

En el catálogo de producción usa `brand=essoria` en el producto. Configura precio recurrente mensual por licencia, sin prueba adicional en Stripe. En el primer tramo hasta una unidad se aplican 1,000 centavos y desde la segunda 750 centavos, sin partes fijas. Usa `billing_scheme=tiered` y `tiers_mode=graduated`. La aplicación desactiva la conversión de moneda y el cálculo automático de impuestos en Checkout. Comprueba el total antes de entregar el enlace. No se genera un CFDI en Essoria. La facturación fiscal y el tratamiento de impuestos se revisan por separado con el responsable de la empresa.

En el portal de gestión habilita el historial de facturas, los cambios de método de pago y la cancelación al final del período. En el portal de cambios permite solo modificar la cantidad del precio autorizado, con `proration_behavior=always_invoice`. Los enlaces de confirmación de cambio y cancelación usan la suscripción guardada para el cliente autenticado.

## Webhook y recuperación

Registra `POST /api/billing/webhook` para eventos de la cuenta propia. La lista completa está en [billingEvents](../src/billing.ts). Selecciona los 18 eventos de Checkout, suscripción, factura, disputa, reembolso y alertas de fraude. Verifica que el destino use instantáneas de API v1 compatibles con la versión del SDK. Conserva los bytes originales hasta validar la firma. Usa destinos separados para las pruebas y la producción.

1. Una sesión abierta para la misma cantidad se reutiliza con claves idempotentes. Si cambia el pedido, primero se cierra la sesión anterior. Una sesión de prueba o el retorno del navegador por sí solos no conceden acceso.
2. Cada evento se procesa una vez y la aplicación relee la suscripción en Stripe. Se verifican cliente, empresa, modo, producto facturado, cantidad y factura pagada. Un aumento impagado no otorga más capacidad ni borra un plazo que ya fue cubierto.
3. Un reembolso total, disputa o alerta de fraude accionable deja un bloqueo persistente. Una disputa resuelta a favor del comercio libera su propio bloqueo. Revisa los demás casos en el Dashboard. Essoria no emite reembolsos automáticos.
4. Ante una incidencia, cierra nuevas ventas con `ESSORIA_COMMERCIAL_READY=false` y conserva la configuración de la cuenta y del webhook. Los clientes existentes aún pueden gestionar su pago y cancelar. Revisa entregas fallidas en Stripe y reenvía el evento original tras corregir la causa. La acción **Actualizar estado** en Mi cuenta permite volver a consultar al proveedor.

## Comprobaciones de una publicación

Ejecuta `npm test`, `npm run check` y `npm run audit:runtime`. Comprueba en Sandbox el alta, las cantidades, los reintentos, una autenticación pendiente, rechazo, cambio de cantidad, prorrateo, renovación, cancelación, reembolso, disputa y eliminación. Verifica la entrega firmada en el destino de producción por separado. Una prueba con tarjetas ficticias nunca demuestra liquidación bancaria real.

Consulta las guías de [precios graduados](https://docs.stripe.com/products-prices/pricing-models#tiers), [suscripciones con Checkout](https://docs.stripe.com/payments/checkout/build-subscriptions), [flujos del portal](https://docs.stripe.com/customer-management/portal-deep-links) y [eventos de cobro](https://docs.stripe.com/billing/subscriptions/webhooks).
