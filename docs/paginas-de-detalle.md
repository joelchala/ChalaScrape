<!--
  Archivo: paginas-de-detalle.md
  Autor: Joel Chala
  Versión: 1.0
  Descripción: Documento de diseño para la extracción de campos en páginas de detalle (Fase 4).
  Ruta: ChalaScrape/docs/paginas-de-detalle.md
-->

# Diseño: Extracción de páginas de detalle (ChalaScrape)

## 1. Objetivo y restricciones base

Enriquecer cada fila ya detectada siguiendo una columna de tipo enlace (`col.key` de `href`) para incorporar columnas adicionales desde su página de detalle. El diseño respeta los principios vigentes del proyecto:

- **Procesamiento 100 % local:** sin servidores intermedios ni telemetría; las descargas ocurren directo en el navegador del usuario.
- **Mínimo privilegio:** preservar `src/manifest.json` sin `host_permissions` fijos mientras sea posible (`sidePanel`, `activeTab`, `scripting`, `storage`).
- **Compatibilidad declarada:** Chrome/Edge/Opera (`MV3`, `>= 116`) y Mozilla Firefox (`>= 140.0`, `sidebar_action`).

---

## 2. Comparativa de enfoques (de menor a mayor privilegio)

### Enfoque A — `fetch` del mismo origen desde el *content script* + `DOMParser` (sin permisos nuevos)

- **Mecanismo:** el panel pasa las URLs del mismo origen al *content script* inyectado bajo `activeTab`; este ejecuta `window.fetch(url, { credentials: 'same-origin', signal })` y analiza el HTML con `new DOMParser().parseFromString(html, 'text/html')`.
- **Seguridad y cumplimiento (código remoto):** `DOMParser` crea un documento DOM inerte; no ejecuta `<script>`, no carga subrecursos ni evalúa código remoto. Solo lee texto/atributos HTML.
- **Comportamiento documentado bajo `activeTab`:**
  - **Chrome / Edge (MV3, Chromium 85+):** las peticiones `fetch` en *content scripts* usan la política *same-origin* y CORS de la página anfitriona. Las solicitudes al mismo origen envían automáticamente las cookies de sesión del usuario (incluidas `HttpOnly`) sin exponerlas al script ni pedir `host_permissions`. Las peticiones a otro origen fallan salvo que el servidor responda con CORS permisivo.
  - **Firefox 140+ (MV3):** el legado `content.fetch` fue eliminado en Firefox 101; `window.fetch` en el *content script* corre en el *Expanded Principal* alineado a MV3 (requiere CORS para otro origen, permite mismo origen con sesión). **Ventaja clave:** como la pestaña no navega, `activeTab` permanece activo durante todo el lote.
- **Limitación SPA / JS y detección propuesta:** no ejecuta JavaScript de la página de detalle, por lo que falla si los campos se hidratan en cliente. **Detección automática:** al probar la 1.ª URL (o tras `3` respuestas `HTTP 200` seguidas) donde **todos** los selectores elegidos devuelvan vacío y el HTML presente señales de *shell* SPA (nodos `#root`, `#app`, `#__next` casi vacíos frente a múltiples `<script>`), pausar, avisar al usuario y ofrecer continuar con el **Enfoque B**.

### Enfoque B — Navegación secuencial en la misma pestaña (sin permisos nuevos)

- **Mecanismo:** reutiliza la pestaña activa para navegar URL por URL (`location.assign` / actualización de pestaña), espera carga completa (`waitTabLoaded`) más un retardo corto de hidratación, reinyecta `src/content/dom.js` + `src/content/detector.js`, extrae los selectores configurados y pasa a la URL siguiente (o regresa al finalizar).
- **Alcance y costo:** funciona con SPAs, *lazy rendering* y autenticación real, a cambio de ocupar la pestaña visible del usuario y multiplicar la latencia por navegación completa (`~2–5 s` por fila).
- **Diferencia crítica de `activeTab` entre navegadores (hecho documentado):**
  - **Chrome / Edge / Opera (MV3):** `activeTab` persiste entre cargas *cross-document* del **mismo origen**, como ya demuestra la paginación de `src/sidepanel/paginate.js`. Se revoca si un enlace redirige a otro origen.
  - **Firefox 140+ (MDN):** `activeTab` persiste en navegaciones *same-document* (`History.pushState` / hash), pero **se revoca al cargar un nuevo documento aunque pertenezca al mismo origen**. En Firefox este enfoque quedaría restringido a SPAs o requeriría intervención manual del usuario por documento (salvo usar C).
- **Reanudación tras interrupción:** guardar un registro `detailJob` en IndexedDB (`nextIndex`, `urls`, `fields`, `doneCount`, `sourceUrl`) tras cada fila o lote pequeño (`5` filas). Si se cierra el panel o el usuario detiene el proceso, al reabrir se ofrece **Reanudar** desde `nextIndex`.

### Enfoque C — `optional_host_permissions` (orígenes distintos o segundo plano)

- **Restricción real de plataforma (hecho documentado):** `permissions.request()` solo puede conceder orígenes contenidos en `optional_host_permissions` dentro de `manifest.json`. Para soportar cualquier dominio destino arbitrario, el manifiesto debe declarar un patrón amplio (`https://*/*`), aunque en tiempo de ejecución solo se solicite un origen puntual.
- **Flujo de solicitud y revocación (hecho documentado):**
  1. Con gesto explícito del usuario en el panel (p. ej., botón *Autorizar dominio*), se llama `chrome.permissions.request({ origins: [detailOrigin + '/*'] })`.
  2. Si se concede, el *service worker* puede hacer `fetch` directo (o abrir una pestaña en segundo plano con `active: false` y `scripting.executeScript` para SPAs) sin ocupar la pestaña principal ni perder acceso al navegar.
  3. **Revocación:** botón *Revocar permisos* en el panel (`chrome.permissions.remove({ origins })`) y gestión nativa del usuario en `chrome://extensions` o en **Firefox `about:addons` → Permisos** (escuchando `permissions.onRemoved`).
- **Riesgos de revisión en tiendas:**
  - **Hechos documentados:** Chrome Web Store, Edge Add-ons y Mozilla AMO exigen que todo permiso (obligatorio u opcional) se justifique bajo el principio de propósito único, cuente con notas claras para revisores indicando qué acción del usuario dispara el diálogo, degrade con elegancia si se rechaza y refleje el alcance en la ficha y política de privacidad (AMO revisa explícitamente el acceso a contenido de sitios).
  - **Estimaciones operativas:** declarar `https://*/*` —incluso en `optional_host_permissions`— probablemente active revisiones manuales más largas, requiera actualizar `store/` y `PRIVACY.md` (incluyendo `data_collection_permissions` si aplicara) y debilite el argumento actual de «cero permisos de host».

| Criterio | Enfoque A (`fetch` + `DOMParser`) | Enfoque B (misma pestaña) | Enfoque C (`optional_host_permissions`) |
| --- | --- | --- | --- |
| Permisos nuevos en manifiesto | Ninguno | Ninguno | Sí (`optional_host_permissions: https://*/*`) |
| Cross-origin | No (salvo CORS) | No (`activeTab` se revoca) | Sí (previa autorización por dominio) |
| Páginas de detalle SPA / JS | No (detectable y derivable a B) | Sí (en Firefox solo *same-document*) | Sí (con pestaña oculta + `scripting`) |
| Ocupa la pestaña visible | No | Sí | No (puede correr en segundo plano) |
| Velocidad y riesgo en tienda | Alta · impacto mínimo en revisión | Baja · impacto mínimo en revisión | Media-Alta · revisión más estricta |

---

## 3. Flujo combinado y control de ejecución

```mermaid
flowchart TD
  U["Usuario elige columna de enlace"] --> O{"¿Mismo origen que la pestaña?"}
  O -- "Sí" --> PICK["Abrir 1.er enlace y elegir campos (startPick)"]
  O -- "No" --> CCHECK{"¿Fase futura C habilitada?"}
  CCHECK -- "No" --> STOP_XO["Avisar límite mismo origen y abortar"]
  CCHECK -- "Sí" --> REQ["Gesto usuario: permissions.request(origen)"]
  REQ --> CMODE["fetch SW o pestaña oculta + checkpoint"]

  PICK --> MODE{"¿Modo elegido?"}
  MODE -- "A: Rápido (fetch)" --> LOOP_A["Lote con retardo + concurrencia 1-2"]
  LOOP_A --> HTTP_OK{"¿HTTP 200?"}
  HTTP_OK -- "429 / 403" --> PAUSE["Pausar, guardar progreso y avisar"]
  HTTP_OK -- "200" --> PARSE["DOMParser y extraer selectores"]
  PARSE --> SPA{"¿Vacío + shell SPA?"}
  SPA -- "Sí" --> ASK_B["Sugerir cambiar a Enfoque B"]
  SPA -- "No" --> SAVE["Guardar celdas e índice en IndexedDB"]

  MODE -- "B: Navegador (JS)" --> LOOP_B["Navegar URL + esperar carga e hidratación"]
  LOOP_B --> EXT_B["Inyectar detector y extraer selectores"]
  EXT_B --> SAVE
  SAVE --> MORE{"¿Quedan filas y sin Detener?"}
  MORE -- "Sí" --> LOOP_A
  MORE -- "No" --> DONE["Actualizar tabla y exportar"]
```

### Control de ritmo y cortes de seguridad

- **Retardo y concurrencia:** retardo configurable igual que en paginación (p. ej. `1.5–5 s` base con *jitter* ±20 %). Concurrencia fija en `1` para Enfoque B y máximo `1–2` peticiones simultáneas en A/C.
- **Corte ante bloqueos (`429` / `403`):** ante `HTTP 429` pausar inmediatamente respetando `Retry-After` (o avisando antes de reintentar manualmente); ante `HTTP 403`, CAPTCHA o redirección a login, detener la cola sin intentar evadir el control. Ante `3` errores de red consecutivos, pausar y ofrecer **Reanudar**.
- **Detener y Reanudar:** en A/C cancelar vuelos activos con `AbortController`; en B detener entre iteraciones sin corromper la fila en curso. El botón principal alterna a **Detener** durante la ejecución y muestra **Reanudar (x / N)** si quedó un `detailJob` pendiente.

---

## 4. Selección de campos y encaje en la arquitectura actual

### Selección interactiva de campos (patrón `startPick`)

1. Para configurar los campos adicionales, el usuario pulsa **Elegir campos del detalle**; el panel abre (o usa en el mismo origen) la **1.ª URL válida** de la columna elegida y activa un selector múltiple reutilizando `startPick` de `src/content/detector.js` (captura de `mouseover`/`click`/`Escape` y atributo `data-chalascrape-pick` con soporte Shadow DOM).
2. Cada clic agrega un campo a la lista del panel con etiqueta editable, tipo de extracción (`text`, `href` o `src`) y ruta CSS relativa generada por `D.cssPath(el)` más selector de respaldo sin clases utilitarias (`UTILITY_CLASS_RE`).
3. En ejecución, tanto `DOMParser` (Enfoque A) como el documento vivo (Enfoque B/C) consultan cada selector; si en `DOMParser` hay nodos faltantes respecto a un campo obligatorio, se activa el aviso de posible SPA.

### Encaje con Plantillas (Fase 3.2) e IndexedDB

- **Plantillas (`src/sidepanel/templates.js`):** añadir propiedad opcional `detail` dentro del esquema (retrocompatible con v1 o incrementando `schemaVersion` a `2` con migración trivial), validada estrictamente con lista blanca de claves: `{ urlColKey, mode, delay, concurrency, fields: [{ key, label, sel, attr }] }`. Respetar la sanitización existente (sin `eval` ni URLs con credenciales).
- **IndexedDB (`src/sidepanel/storage.js`):**
  - Las filas conservan siempre sus cadenas originales; las nuevas columnas se agregan al final de `state.cols` con `col.key` prefijado (`detail:<campo>`) para no colisionar con el listado principal y mantener `keyVersion: 2`.
  - Si una fila carece de URL o falla tras reintento opcional, su celda queda `""` sin desplazar columnas; al terminar o pausar se ejecuta `saveDataset()` con el estado del lote (`detailJob`) dentro del registro `current`.
  - La vista previa, `src/sidepanel/types.js` (limpieza no destructiva de precios/fechas traídos del detalle) y `src/sidepanel/export.js` funcionan sin cambios estructurales.

---

## 5. Consideraciones éticas y legales (solo riesgos, no asesoría legal)

- **Términos de servicio y `robots.txt`:** automatizar N visitas adicionales puede contravenir términos contractuales de ciertos portales incluso usando la propia sesión del usuario; conviene recordar al usuario revisar las condiciones del sitio.
- **Carga sobre el servidor origen:** un listado de `1,000` filas multiplica por `1,000` las solicitudes respecto a paginar; limitar concurrencia (`1–2`) y forzar retardo mínimo (`>= 1 s`) reduce el riesgo de saturación o bloqueo IP/cuenta.
- **Datos personales y sesiones autenticadas:** si la página contiene correos, teléfonos o perfiles privados visibles tras iniciar sesión, el usuario asume la responsabilidad de su tratamiento conforme a las leyes de protección de datos aplicables. ChalaScrape procesa todo en local y no transmite ni almacena datos en servidores externos. *(Nota: este apartado resume riesgos operativos y no constituye asesoramiento legal).*

---

## 6. Estimación de esfuerzo y recomendación

**Supuestos:** 1 desarrollador familiarizado con la base actual (`src/sidepanel/`, `src/content/`, `tests/e2e.mjs`), incluyendo UI accesible en el panel, traducciones `src/_locales/es` y `src/_locales/en`, pruebas unitarias y fixtures E2E locales.

| Alcance | Estimación | Entregables principales |
| --- | --- | --- |
| **Enfoque A** (`fetch` + `DOMParser` + selector múltiple + detección SPA) | **3–4 días** | UI de columna origen/campos, `detail.js`, control `429/403`, pruebas unitarias y fixture E2E |
| **Enfoque B** (navegación secuencial + checkpoint IndexedDB + reanudación) | **2–3 días** | Bucle en pestaña, persistencia `detailJob`, fallback desde A, fixture SPA E2E y aviso Firefox |
| **Integración con Plantillas (v2)** | **1 día** | Extensión de `templates.js`/`templates-ui.js` y validación JSON estricta |
| **Enfoque C** (`optional_host_permissions` + fetch SW/pestaña oculta + tiendas) | **4–5 días** | Flujo `permissions.request/remove`, manejo en SW/Firefox, actualización de `store/` y privacidad |

### Recomendación final

1. **Priorizar Enfoque A + Enfoque B sin permisos nuevos (Entrega inicial de Fase 4):** cubre el caso mayoritario (enlaces al mismo origen en listados SSR con **A** en alta velocidad, y respaldo automático guiado hacia **B** cuando se detecte una SPA en Chrome/Edge, documentando en UI la restricción de `activeTab` en Firefox para documentos completos). Mantiene `src/manifest.json` intacto y cero fricción en tiendas.
2. **Postergar Enfoque C:** implementarlo únicamente en una fase posterior si los usuarios reportan demanda real por enriquecimiento *cross-origin* o ejecución en segundo plano que justifique asumir la declaración opcional `https://*/*` y su carga adicional de revisión en Chrome Web Store, Edge Add-ons y AMO.
