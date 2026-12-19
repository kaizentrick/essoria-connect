# Diagnóstico de errores de Essoria

## Alcance

En Sentry y en Error Tracking de PostHog abre el proyecto Essoria y filtra por `environment=production` y `signal=runtime`. La etiqueta `section` identifica el área y `surface` separa navegador y servidor. La referencia aleatoria del incidente coincide en ambos servicios, con guiones en PostHog y sin ellos en Sentry. Una referencia identifica un incidente y no permite seguir a un usuario.

Para investigar un fallo, abre la revisión de Git indicada en `build` y consulta la línea y la columna del archivo. El servidor resuelve localmente las posiciones de TypeScript con los mapas generados por el compilador. Si falta el mapa se conserva la ubicación en `dist/`. La web utiliza archivos originales sin minificar. En una caída, se conserva como máximo un informe validado en `pending-fault.json` dentro del directorio privado de datos para despacharlo en el arranque siguiente. Una terminación forzosa del sistema puede impedir el informe.

El navegador envía al mismo origen un tipo y una ubicación de código predefinidos. Las aplicaciones de terceros, credenciales, mensajes de error originales, contenidos de formularios, conversaciones, teléfonos, nombres, cookies, títulos de página y direcciones web quedan fuera de los informes. Los SDK solo se ejecutan en el servidor. Las grabaciones de sesión, perfiles de personas y trazas de actividad están desactivados.

## Configuración

Ambos destinos son opcionales. Usa el gestor de credenciales de la instalación o `providers/monitoring.json` dentro del directorio de datos con propietario del servicio y modo `0600`. Las propiedades admitidas son `sentryDsn`, `posthogKey` y `posthogHost`. El host de ingesta debe corresponder a la región del proyecto. El archivo tiene prioridad sobre las variables `SENTRY_DSN`, `POSTHOG_PROJECT_TOKEN` y `POSTHOG_HOST`. El archivo `posthog.json` del repositorio solo indica el proyecto para las herramientas de administración.

El sistema agrupa fallos repetidos durante dos minutos, admite hasta seis ubicaciones por página y limita cada origen de errores (web y servidor) a 16 informes por hora y 48 por día UTC mientras el proceso está activo. Una interrupción del destino o el límite de envío pueden reducir el recuento. Evita utilizar estos eventos para estimar clientes afectados o facturación.

## Verificación

Ejecuta `npm test` antes de publicar. Las pruebas inspeccionan los envíos reales de ambos SDK mediante transportes locales, prueban el rechazo de datos ajenos al esquema y simulan una caída en un subproceso. Después de publicar, comprueba la revisión de `/health`, confirma que se carga el script propio de diagnóstico y usa un único error sintético sin datos de clientes. Filtra por `signal=verification` en ambos destinos y comprueba la revisión y el tipo de prueba antes de resolver únicamente los avisos de prueba.
