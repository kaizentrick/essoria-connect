# Roadmap de Essoria

## Base disponible

Transporte propio de WhatsApp QR con Baileys, cuentas y credenciales separadas, búsquedas/recibos/envíos idempotentes, MCP HTTP/OAuth/stdio, Code Mode opcional, web multipágina y panel de instancias, agentes, mensajes y cuenta. Stripe permite contratar varias instancias en una sola suscripción mensual, con gestión de cantidades y cancelación. El despliegue mantiene el control independiente del registro y de las ventas.

## Verificación antes de ampliar una instalación

1. Vincular dos teléfonos de prueba como dispositivos nuevos, uno por cuenta. Mantener Evolution mientras se valida la nueva base.
2. Probar uno a otro en ambos sentidos, envío a uno mismo, número nuevo con WhatsApp, grupos permitidos y archivos. Confirmar recepción en los teléfonos y recibos.
3. Reiniciar el servicio conservando el disco, comprobar identidad de ambas cuentas, conexión, historial disponible y nuevos envíos. Probar pausa, revocación y desvinculación.
4. Aceptar recuperación y eliminación, backup cifrado y restauración aislada. No iniciar una copia restaurada de una sesión que todavía tiene otro escritor.
5. Verificar Checkout, la renovación simulada, los ajustes y las bajas en Sandbox. Confirmar la recepción de eventos firmados en la cuenta de producción.

Una vez aceptada esa base, retirar servicios/túnel de Evolution con inventario y copia de recuperación. No borrar sesiones previas por el mero hecho de obtener un QR nuevo.

## Siguiente producto

Invitaciones/equipo, almacenamiento y retención por cuenta, métricas operativas sin contenido privado, exportación de datos y seguimiento de capacidad. La apertura pública de la bandeja de Instagram, Messenger y WhatsApp Business Platform requiere revisión y habilitación de Meta. La conexión por QR mantiene un transporte independiente.
