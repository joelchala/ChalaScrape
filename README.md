# ChalaScrape

Extensión para Google Chrome, Microsoft Edge, Opera y Mozilla Firefox (Manifest V3) que extrae tablas, listas y tarjetas de cualquier web a Excel (`.xlsx`) o CSV con un clic. **100 % gratuita, con todas las funciones incluidas y procesamiento 100 % local en tu navegador, sin envío de datos.**

## Estructura

| Carpeta | Qué es |
|---|---|
| `manifest.json`, `background.js` | Manifest V3 (`v1.3.1`) y service worker (inyección multi-frame selectiva bajo `activeTab`). Permisos: `sidePanel`, `activeTab`, `scripting`, `storage`. |
| `content/` | Detector robusto (`dom.js`, `detector.js`, `overlay.css`): respaldo estructural (Tailwind/hash), rejillas ARIA, Shadow DOM abierto, iframes del mismo origen, aviso de cross-origin y selección manual. |
| `sidepanel/` | Panel lateral: configuración (`config.js`), persistencia IndexedDB + migración (`storage.js`), fusión y deduplicación (`merge.js`), paginación y resolución de frame (`paginate.js`), UI y diálogos (`ui.js`), limpieza de tipos (`types.js`), plantillas por sitio (`templates.js`), scroll incremental (`scroll.js`), exportación por lotes/TSV/JSON (`export.js`), orquestador (`app.js`) y licencias inactivas (`index.html`, `styles.css`, `license.js`). |
| `icons/` | Logotipo SVG e iconos PNG (`16`, `32`, `48`, `128`). |
| `lib/` | SheetJS 0.20.3 (`xlsx.full.min.js`), incluido localmente. |
| `_locales/` | Español (`es`, por defecto) e inglés (`en`). |
| `server/` | Backend de licencias con PayPal (Vercel Function, sin base de datos; inactivo con `MONETIZATION_ENABLED = false`). |
| `scripts/pack.ps1` | Empaquetador que genera `dist/ChalaScrape-<versión>.zip` (Chrome/Edge/Opera) y `dist/ChalaScrape-<versión>-firefox.zip` (Firefox AMO con `sidebar_action`), neutralizando `DEV_KEY`. |
| `scripts/generate-store-assets.mjs` | Generador de piezas promocionales (`promo-440x280.png` y `destacada-1400x560.png`) en `store/screenshots/`. |
| `store/` | Fichas (`LISTING.md`, `CHROME.md`, `GUIA.md`) y capturas/banners (`store/screenshots/`). |
| `dist/` | Paquetes `.zip` listos para subir a Chrome Web Store, Microsoft Edge Add-ons, Opera Add-ons y Mozilla Firefox AMO. |
| `test/` | Pruebas (`e2e.mjs`, `e2e-firefox.mjs`, `detector.test.mjs`, `paginate.test.mjs`, `types.test.mjs`, `templates.test.mjs`, `monetization.test.mjs`, `storage.test.mjs`, `export.test.mjs`, `scroll.test.mjs`, `verify_smoke.mjs`, `fixtures/`, `smoke.html`, `infinite-scroll.html`, `demo.html`). No van en el ZIP de la tienda. |

## Cargar la extensión

1. **Chrome / Edge:** abre `chrome://extensions` (o `edge://extensions`), activa **Modo de desarrollador**, pulsa **Cargar descomprimida** y elige la raíz de este repositorio.
2. **Mozilla Firefox (carga temporal):** ejecuta `scripts\pack.ps1`, abre `about:debugging#/runtime/this-firefox`, pulsa **Cargar complemento temporal…** y selecciona `dist/ChalaScrape-1.3.0-firefox.zip`.
3. Abre una página con un listado y haz clic en el icono de ChalaScrape.

## Estado y tiendas

- **Microsoft Edge Add-ons:** Publicada (`v1.0.1`; `v1.3.0` en desarrollo) — [ChalaScrape en Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/chalascrape-datos-web-a-/onapjfkfnjifcegfkcdnjdobfddmddgi).
- **Opera Add-ons:** [Complementos de Opera](https://addons.opera.com/developer/) *(en preparación; usa `dist/ChalaScrape-1.3.0.zip`)*.
- **Mozilla Firefox Add-ons (AMO):** envío registrado en revisión (`chalascrape`, ID `3141737`, `chalascrape@chaladev.site`, `sidebar_action`).
- **Chrome Web Store:** en espera por límite de cupo de publicaciones en la cuenta. Detalle en [store/LISTING.md](store/LISTING.md) y [store/CHROME.md](store/CHROME.md).
- **Sitio oficial (Suite Chala):** [chaladev.site](https://chaladev.site/) · **Contacto:** [info@chaladev.site](mailto:info@chaladev.site)
- **Versión `1.3.0`** (modo 100 % gratuito y 100 % local): limpieza de tipos no destructiva por columna para Excel (`.xlsx`), detector con huella estructural, selección manual de contenedor, soporte para rejillas ARIA, Shadow DOM abierto, iframes del mismo origen (con aviso en cross-origin) y listas virtualizadas.

## Limpieza de tipos por columna (no destructiva)

- IndexedDB conserva siempre las cadenas originales extraídas de la página.
- Al activar **Limpieza de tipos (Excel)**, la extensión infiere por columna (umbral mínimo del 80 % de celdas no vacías; en la vista previa usa una muestra acotada con caché y al exportar recorre todo el dataset) números (`es`, `en`, `fr` y negativos contables), monedas, porcentajes y fechas (en serie UTC sin desfase de zona horaria), y señala en la cabecera cualquier columna ambigua (por ejemplo `1.234`, `1,500` o `05/06/2026`) para que el usuario elija el formato regional. Ceros a la izquierda (`00123`), teléfonos y números con más de 15 dígitos significativos permanecen como texto. Fechas con hora (`2026-11-27 14:30`) y fechas con nombre de mes (`27 nov 2026`, `Nov 27, 2026`) se conservan como texto en esta versión.
- **CSV, TSV y JSON conservan el texto original** sin alteraciones para preservar el dato crudo en texto plano y no romper delimitadores ni formatos locales, mientras que **`.xlsx`** escribe los valores numéricos y fechas reales con su formato de celda (`z`) respetando decimales y ausencia de separadores de miles (por ejemplo años como `2026` usan formato `"0"`).

## Plantillas por sitio

- Guarda la configuración completa de extracción de un sitio (`group`, columnas renombradas/ocultas por `col.key`, tipos de columna, botón «Siguiente», modo, retardo, `dedupe`, `cleanTypes` y `keyVersion`) en `chrome.storage.local` bajo `templates`.
- Usa coincidencia por comodín simple (`*`) en O(N·M) sin expresiones regulares escritas por el usuario (inmune a ReDoS y compatible con Firefox 140+). Al sugerir el patrón desde una pestaña elimina automáticamente la query y el hash (`origin + pathname + *`) y, al exportar, advierte si algún patrón contiene parámetros potencialmente sensibles (`token`, `session`, `sid`, `key`, `auth`, `password`, `email`, `user`). Al visitar una URL coincidente muestra un aviso discreto para aplicar la plantilla más específica con un clic (nunca la aplica en silencio) y vuelve a la autodetección con aviso si el contenedor o sus claves ya no coinciden.
- **Limitación en SPAs:** la coincidencia de plantilla y el aviso correspondiente se evalúan únicamente al pulsar **Detectar datos** o al abrir/restaurar el panel; las navegaciones internas de una *Single Page Application* que cambien la URL sin volver a detectar no re-evalúan automáticamente el banner.
- La importación/exportación JSON exige `schemaVersion: 1`, rechaza campos desconocidos y prototipos peligrosos, limita a `1 MB` / `200` plantillas y renderiza todos los textos mediante `textContent` (nunca `innerHTML`).

## Modo gratuito e interruptor de monetización

- **Actual (`MONETIZATION_ENABLED = false` en `sidepanel/config.js`):** 100 % gratis con **todas las funciones activas** (filas ilimitadas, paginación automática, scroll infinito y exportación a `.xlsx`, CSV, JSON y TSV), sin recopilación de datos ni envío a servidores externos. Para paginar, ChalaScrape puede solicitar las páginas siguientes del mismo sitio que estás visitando, usando tu sesión del navegador; esas páginas se procesan localmente y ningún dato se envía a ChalaScrape ni a terceros.
- El código de licencias/PayPal en `sidepanel/license.js` y `server/` se conserva intacto pero inactivo. Si en el futuro se habilita (`MONETIZATION_ENABLED = true`), reactiva los planes Free/Pro (tope `FREE_ROWS = 50` en CSV y licencia de pago único vía PayPal).

## Reactivar monetización

Para volver a habilitar el cobro Pro y la validación de licencias de forma coordinada, activa todos estos interruptores:

1. **`MONETIZATION_ENABLED = true`** en `sidepanel/config.js`: reactiva el tope `FREE_ROWS` en el plan gratuito, muestra el modal e insignia de licencia en el panel, habilita la validación contra el servidor y hace que `scripts/pack.ps1` agregue `optional: ["authenticationInfo"]` en `data_collection_permissions` de Firefox.
2. **`PURCHASES_ENABLED = true`** en `server/public/index.html`: oculta el aviso gratuito y vuelve a mostrar el precio y el botón de compra de PayPal en la landing.
3. **Variable de entorno `PURCHASES_ENABLED=true`** en Vercel (proyecto de `server/`): habilita los endpoints `create` y `capture` de `server/api/paypal.js` (con otro valor responden `503`) y requiere hacer *redeploy*.
4. **Restaurar texto en `server/public/privacy.html`** (y actualizar las fichas en `store/`): descomentar en español e inglés las secciones **3** («Lo único que se envía a nuestro servidor» / «The only thing sent to our server»), **4** («Pagos» / «Payments» y política de reembolsos de 7 días) y el detalle de estado de licencia en la sección **6** (`storage`), marcados con `RESTAURAR SI SE REACTIVA MONETIZATION_ENABLED = true` y `RESTORE IF MONETIZATION_ENABLED = true IS RE-ENABLED`.

## Licencias con PayPal (inactivo)

Cuando `MONETIZATION_ENABLED = true`, la clave de licencia es el ID del cobro en PayPal. El backend la valida consultándole a PayPal, así que un reembolso revoca Pro.

1. Crea una app REST en [developer.paypal.com](https://developer.paypal.com) y copia su Client ID y su Secret.
2. Despliega `server/` en Vercel (Root Directory: `server`) con estas variables de entorno:

   | Variable | Valor |
   |---|---|
   | `PAYPAL_CLIENT_ID` | Client ID de la app |
   | `PAYPAL_CLIENT_SECRET` | Secret de la app |
   | `PAYPAL_ENV` | `sandbox` o `live` |
   | `PRICE` | Precio, p. ej. `9.99` |
   | `CURRENCY` | Moneda, p. ej. `USD` |

3. En `sidepanel/license.js`, verifica la URL del despliegue en `SERVER` (actual: `https://scrape.chaladev.site`). Para pruebas locales en modo monetizado, usa la clave de desarrollo `CHALA-DEV-2026` (neutralizada automáticamente al empaquetar).

## Pruebas

```bash
# Backend con PayPal simulado
node server/test.mjs

# Interruptor de monetización y auditoría de paquetes ZIP
node test/monetization.test.mjs

# Persistencia IndexedDB y migración desde storage.local
node test/storage.test.mjs

# Exportación (TSV, JSON, XLSX >50k y portapapeles)
node test/export.test.mjs

# Selección incremental en scroll infinito
node test/scroll.test.mjs

# Detector (clases no confiables, huella estructural, Shadow DOM)
node test/detector.test.mjs

# Paginación por fetch mismo origen, corte 429/403 y respaldo Firefox
node test/paginate.test.mjs

# Limpieza de tipos y formato z para Excel
node test/types.test.mjs

# Plantillas por sitio y validación de JSON no confiable
node test/templates.test.mjs

# Prueba de humo (Chrome headless vía CDP sobre test/smoke.html)
node test/verify_smoke.mjs

# Extensión real en Chromium con fixtures locales (opcional: --live para sitios externos)
node test/e2e.mjs "C:\Program Files\Google\Chrome\Application\chrome.exe" "D:\Extencion\ChalaScrape" "%TEMP%\chalascrape-e2e"

# Extensión real en Mozilla Firefox (sobre dist/ChalaScrape-<versión>-firefox.zip vía Marionette)
node test/e2e-firefox.mjs
```

`test/smoke.html` prueba el detector y el panel con `chrome.*` simulado: puedes ejecutarla de forma desatendida con `node test/verify_smoke.mjs` (acepta la ruta al navegador como argumento opcional) o sirviendo la raíz por HTTP (`python -m http.server 8765`) y abriendo `/test/smoke.html`.

## Publicar

```powershell
powershell -ExecutionPolicy Bypass -File scripts\pack.ps1
```

Genera `dist/ChalaScrape-<versión>.zip` (Chrome/Edge/Opera) y `dist/ChalaScrape-<versión>-firefox.zip` (`chalascrape@chaladev.site`, Firefox `>= 140.0` con `sidebar_action` y `data_collection_permissions.required: ["none"]` cuando la monetización está apagada), neutralizando `DEV_KEY` y excluyendo `server/`, `test/`, `store/`, `scripts/` y `.claude/`. El paso a paso para subirla a cada tienda está en [store/GUIA.md](store/GUIA.md) y los textos en [store/LISTING.md](store/LISTING.md).

## Backlog técnico

- **`XLSX.write` en Web Worker:** con conjuntos de `50k × 20` columnas la escritura `.xlsx` tarda ~`9.7 s` (`xlsxExportMs ≈ 9738 ms`) y bloquea brevemente el hilo del panel al final; trasladar la serialización a un Web Worker mantendrá la interfaz receptiva.
- **Dividir `sidepanel/types.js` (952 líneas):** separar en módulos específicos de analizadores (*parsers* de números, monedas y fechas), inferencia (muestreo y desambiguación) y conversión/formateo de celdas para Excel.

## Suite Chala

**ChalaScrape** forma parte de la **Suite Chala** ([chaladev.site](https://chaladev.site/)) de extensiones para navegador enfocadas en privacidad, rendimiento y productividad:

- **[Chalablock](https://github.com/joelchala/Chalablock)** — Bloqueador de anuncios y rastreadores ligero (Manifest V3)
- **[ChalaCookiesEdit](https://github.com/joelchala/ChalaCookiesEdit)** — Editor de cookies local con soporte CHIPS, incógnito, bloqueo e inspector JWT
- **[ChalaDev](https://github.com/joelchala/ChalaDev)** — Suite de utilidades locales en el Side Panel para desarrolladores y diseñadores UI/UX
- **[ChalaReader](https://github.com/joelchala/ChalaReader)** — Modo lectura limpio con Shadow DOM, temas visuales, Markdown, PDF y guardado offline
- **[ChalaScrape](https://github.com/joelchala/ChalaScrape)** — Extractor visual de tablas, listas y tarjetas web a Excel (`.xlsx`) y CSV
- **[ChalaTabs](https://github.com/joelchala/ChalaTabs)** — Gestor de pestañas en espacios de trabajo, ahorro de RAM y buscador instantáneo
- **[ChalaVoice](https://github.com/joelchala/ChalaVoice)** — Lector en voz alta 100% local con Popup, Mini Barra Flotante, Modo Inspector y lector de libros (`.epub`, `.md`, `.txt`)
- **[ChalaVPN](https://github.com/joelchala/ChalaVPN)** — Proxy PAC seguro por país con rotación automática y protección WebRTC
