# ChalaScrape

Extensión para Google Chrome, Microsoft Edge, Opera y Mozilla Firefox (Manifest V3) que extrae tablas, listas y tarjetas de cualquier web a Excel (`.xlsx`) o CSV con un clic. **100 % gratuita, con todas las funciones incluidas y procesamiento 100 % local en tu navegador, sin envío de datos.**

## Estructura

```text
ChalaScrape/
├── .github/workflows/
│   └── build.yml                  # Compilación y release automático en GitHub Actions
├── dist/
│   ├── README.md                  # Instrucciones de instalación desde dist/
│   ├── version                    # Versión de compilación (1.3.1)
│   └── build/                     # Salida generada por tools/make-mv3.mjs (gitignored)
├── docs/
│   ├── README.md
│   └── paginas-de-detalle.md      # Diseño de extracción en páginas de detalle
├── src/
│   ├── _locales/                  # Español (es, por defecto) e inglés (en)
│   ├── content/                   # Detector robusto (dom.js, detector.js, overlay.css)
│   ├── icons/                     # Logotipo SVG e iconos PNG (16, 32, 48, 128)
│   ├── lib/                       # SheetJS 0.20.3 (xlsx.full.min.js) incluido localmente
│   ├── sidepanel/                 # Panel lateral (config.js, storage.js, merge.js, paginate.js, ui.js, types.js, templates.js, scroll.js, export.js, app.js, license.js, index.html, styles.css)
│   ├── background.js              # Service worker MV3 (inyección multi-frame bajo activeTab)
│   └── manifest.json              # Manifest V3 con permisos mínimos (sidePanel, activeTab, scripting, storage)
├── store/
│   ├── LISTING.md                 # Ficha para Microsoft Edge Add-ons y tiendas
│   ├── CHROME.md                  # Ficha y estado para Chrome Web Store
│   ├── GUIA.md                    # Paso a paso de publicación en tiendas
│   ├── logo-300x300.png           # Logo de tienda (300×300)
│   ├── icono-tienda-128.png       # Icono de tienda Chrome (128×128)
│   ├── promo-440x280.png          # Mosaico promocional (440×280)
│   ├── destacada-1400x560.png     # Banner destacado (1400×560)
│   ├── 01-deteccion-tarjetas.png  # Captura 1280×800
│   ├── 02-tabla-detectada.png     # Captura 1280×800
│   ├── 03-plan-pro.png            # Captura 1280×800
│   └── paquetes/                  # ZIPs generados para tiendas (gitignored)
├── tests/
│   ├── verify.mjs                 # Suite de verificación automatizada (npm test)
│   ├── load-xlsx.mjs              # Cargador local de SheetJS para pruebas ESM
│   ├── e2e.mjs                    # Pruebas E2E reales en Chromium
│   ├── e2e-firefox.mjs            # Pruebas E2E reales en Mozilla Firefox
│   ├── verify_smoke.mjs           # Prueba de humo headless sobre tests/smoke.html
│   ├── fixtures/                  # Fixtures HTML locales
│   └── *.test.mjs, *.html         # Pruebas unitarias y páginas de prueba
├── tools/
│   ├── make-mv3.mjs               # Empaquetador Chromium/Edge/Firefox (.zip y unpacked)
│   ├── make-mv3.sh                # Wrapper Bash del empaquetador
│   ├── make-clean.sh              # Limpieza de dist/build
│   └── generate-store-assets.mjs  # Generador de piezas promocionales en store/
├── LICENSE.txt                    # Licencia MIT
├── PRIVACY.md                     # Política de privacidad bilingüe (ES + EN)
├── THIRD_PARTY_NOTICES.md         # Atribución y licencia Apache-2.0 de SheetJS
├── package.json                   # Scripts build, assets y test (Node >=22)
└── README.md
```

## Cargar la extensión

1. **Chrome / Edge:** ejecuta `npm run build` (opcional si cargas `src/` directo), abre `chrome://extensions` (o `edge://extensions`), activa **Modo de desarrollador**, pulsa **Cargar descomprimida** y elige `dist/build/ChalaScrape.chromium/` (o `src/`).
2. **Mozilla Firefox (carga temporal):** ejecuta `npm run build`, abre `about:debugging#/runtime/this-firefox`, pulsa **Cargar complemento temporal…** y selecciona `store/paquetes/ChalaScrape_1.3.1.firefox.zip`.
3. Abre una página con un listado y haz clic en el icono de ChalaScrape.

## Estado y tiendas

- **Microsoft Edge Add-ons:** Publicada (`v1.0.1`; `v1.3.1` en desarrollo) — [ChalaScrape en Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/chalascrape-datos-web-a-/onapjfkfnjifcegfkcdnjdobfddmddgi).
- **Opera Add-ons:** [Complementos de Opera](https://addons.opera.com/developer/) *(en preparación; usa `store/paquetes/ChalaScrape_1.3.1.chromium.zip`)*.
- **Mozilla Firefox Add-ons (AMO):** envío registrado en revisión (`chalascrape`, ID `3141737`, `chalascrape@chaladev.site`, `sidebar_action`).
- **Chrome Web Store:** en espera por límite de cupo de publicaciones en la cuenta. Detalle en [store/LISTING.md](store/LISTING.md) y [store/CHROME.md](store/CHROME.md).
- **Sitio oficial:** [chaladev.site/products/chalascrape](https://chaladev.site/products/chalascrape) · **Suite Chala:** [chaladev.site](https://chaladev.site/) · **Contacto:** [info@chaladev.site](mailto:info@chaladev.site) · **Privacidad:** [PRIVACY.md](PRIVACY.md)
- **Versión `1.3.1`** (modo 100 % gratuito y 100 % local): limpieza de tipos no destructiva por columna para Excel (`.xlsx`), detector con huella estructural, selección manual de contenedor, soporte para rejillas ARIA, Shadow DOM abierto, iframes del mismo origen (con aviso en cross-origin) y listas virtualizadas.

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

- **Actual (`MONETIZATION_ENABLED = false` en `src/sidepanel/config.js`):** 100 % gratis con **todas las funciones activas** (filas ilimitadas, paginación automática, scroll infinito y exportación a `.xlsx`, CSV, JSON y TSV), sin recopilación de datos ni envío a servidores externos. Para paginar, ChalaScrape puede solicitar las páginas siguientes del mismo sitio que estás visitando, usando tu sesión del navegador; esas páginas se procesan localmente y ningún dato se envía a ChalaScrape ni a terceros.
- **Sin backend en Vercel:** se eliminó la antigua carpeta `server/` y cualquier enlace con Vercel. El código cliente de licencias en `src/sidepanel/license.js` se conserva inactivo detrás de `MONETIZATION_ENABLED = false`, y `tools/make-mv3.mjs` neutraliza automáticamente `SERVER` y `DEV_KEY` al empaquetar.
- Si en algún momento decidieras reactivar el plan Pro (`MONETIZATION_ENABLED = true` en `src/sidepanel/config.js`), habría que:
  1. Implementar un endpoint PHP opcional en `chaladev.site` (Hostinger) para crear/capturar órdenes y validar licencias contra PayPal, y apuntar `SERVER` en `src/sidepanel/license.js` a `https://chaladev.site`.
  2. Actualizar [PRIVACY.md](PRIVACY.md), las fichas en `store/` y la política de privacidad en `chaladev.site` para declarar la validación de la clave de licencia (incluido `optional: ["authenticationInfo"]` en Firefox, que `tools/make-mv3.mjs` añade automáticamente cuando `MONETIZATION_ENABLED = true`).
  3. Para pruebas locales en modo monetizado, usar la clave de desarrollo `CHALA-DEV-2026` (neutralizada automáticamente al empaquetar).

## Pruebas

```bash
# Suite completa de verificación (estructura, manifest, i18n, ZIPs y todas las pruebas unitarias)
npm test

# Interruptor de monetización y auditoría de paquetes ZIP
node tests/monetization.test.mjs

# Persistencia IndexedDB y migración desde storage.local
node tests/storage.test.mjs

# Exportación (TSV, JSON, XLSX >50k y portapapeles)
node tests/export.test.mjs

# Selección incremental en scroll infinito
node tests/scroll.test.mjs

# Detector (clases no confiables, huella estructural, Shadow DOM)
node tests/detector.test.mjs

# Paginación por fetch mismo origen, corte 429/403 y respaldo Firefox
node tests/paginate.test.mjs

# Limpieza de tipos y formato z para Excel
node tests/types.test.mjs

# Plantillas por sitio y validación de JSON no confiable
node tests/templates.test.mjs

# Prueba de humo (Chrome headless vía CDP sobre tests/smoke.html)
npm run test:smoke

# Extensión real en Chromium con fixtures locales (opcional: --live para sitios externos)
node tests/e2e.mjs "C:\Program Files\Google\Chrome\Application\chrome.exe" "D:\Extencion\ChalaScrape\src" "%TEMP%\chalascrape-e2e"

# Extensión real en Mozilla Firefox (sobre store/paquetes/ChalaScrape_<versión>.firefox.zip vía Marionette)
node tests/e2e-firefox.mjs
```

`tests/smoke.html` prueba el detector y el panel con `chrome.*` simulado: puedes ejecutarla de forma desatendida con `npm run test:smoke` (acepta la ruta al navegador como argumento opcional) o sirviendo la raíz por HTTP (`python -m http.server 8765`) y abriendo `/tests/smoke.html`.

## Publicar

```bash
npm run build
```

Genera `dist/build/ChalaScrape.chromium/`, `store/paquetes/ChalaScrape_<versión>.chromium.zip`, `store/paquetes/ChalaScrape_<versión>.edge.zip` y `store/paquetes/ChalaScrape_<versión>.firefox.zip` (`chalascrape@chaladev.site`, Firefox `>= 140.0` con `sidebar_action` y `data_collection_permissions.required: ["none"]` cuando la monetización está apagada), neutralizando `DEV_KEY` y `SERVER` y excluyendo `tests/`, `store/`, `tools/`, `.claude/` y `.github/`. El paso a paso para subirla a cada tienda está en [store/GUIA.md](store/GUIA.md) y los textos en [store/LISTING.md](store/LISTING.md).

## Backlog técnico

- **`XLSX.write` en Web Worker:** con conjuntos de `50k × 20` columnas la escritura `.xlsx` tarda ~`9.7 s` (`xlsxExportMs ≈ 9738 ms`) y bloquea brevemente el hilo del panel al final; trasladar la serialización a un Web Worker mantendrá la interfaz receptiva.
- **Dividir `src/sidepanel/types.js` (952 líneas):** separar en módulos específicos de analizadores (*parsers* de números, monedas y fechas), inferencia (muestreo y desambiguación) y conversión/formateo de celdas para Excel.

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

Licenciado bajo la licencia [MIT](LICENSE.txt).
