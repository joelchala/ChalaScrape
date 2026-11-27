/*
 * Archivo: dom.js
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Utilidades DOM para Shadow DOM abierto, detección de clases no confiables, huella estructural y ARIA.
 * Ruta: ChalaScrape/content/dom.js
 */

(() => {
  if (window.__chalaScrapeDom) return;

  const SKIP = new Set([
    'script', 'style', 'noscript', 'template', 'svg', 'br', 'hr',
    'link', 'meta', 'iframe', 'canvas', 'select', 'option',
  ]);
  const TABLE_PARTS = /^(table|thead|tbody|tfoot|tr)$/;
  const CLICKABLE = 'a, button, [role="button"], input[type="button"], input[type="submit"]';
  const ARIA_TABLE_ROLES = /^(table|grid|treegrid)$/;
  const ARIA_CELL_SEL = '[role="cell"], [role="gridcell"], [role="rowheader"]';

  // Patrones de clases generadas por CSS-in-JS, CSS Modules o utilidades tipo Tailwind/Bootstrap.
  const HASH_PREFIX_RE = /^(css|sc|jsx|emotion|styled|svelte|chakra|tw)-[a-z0-9_-]{3,}$/i;
  const CSS_MODULE_RE = /(^_[a-z0-9]+_[a-z0-9]{4,}(?:_\d+)?$|__[a-z0-9]{4,}(?:_\d+)?$)/i;
  const HASH_TOKEN_RE = /^(?=.*[a-z])(?=.*\d)[a-z0-9]{6,}$/i;
  const UTILITY_CLASS_RE = /^(flex|inline-flex|grid|inline-grid|block|inline-block|inline|hidden|relative|absolute|fixed|sticky|contents|grow|shrink|truncate|underline|italic|uppercase|lowercase|capitalize|antialiased|d-(?:(?:sm|md|lg|xl|xxl)-)?(?:none|inline|inline-block|block|grid|table|table-row|table-cell|flex|inline-flex)|flex-\S+|col-span-\d+|col-start-\d+|col-end-\d+|row-span-\d+|grid-cols-\S+|grid-rows-\S+|gap-\S+|space-[xy]-\S+|[pm][trblxy]?-\S+|bg-\S+|text-\S+|border(?:-[trblxy])?(?:-\S+)?|rounded(?:-\S+)?|shadow(?:-\S+)?|w-\S+|min-w-\S+|max-w-\S+|h-\S+|min-h-\S+|max-h-\S+|items-\S+|justify-\S+|content-\S+|self-\S+|place-\S+|font-\S+|leading-\S+|tracking-\S+|opacity-\S+|z-\S+|overflow-\S+|cursor-\S+|transition(?:-\S+)?|duration-\S+|ring(?:-\S+)?|divide-\S+)$/;

  const OVERLAY_CSS = `
    [data-chalascrape="container"] { outline: 3px solid #06B6D4 !important; outline-offset: 3px !important; }
    [data-chalascrape="item"] { outline: 2px dashed rgba(6, 182, 212, 0.75) !important; outline-offset: -2px !important; }
    [data-chalascrape-pick] { outline: 3px solid #10B981 !important; outline-offset: 2px !important; cursor: crosshair !important; }
  `;

  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const classOf = (el) => el.getAttribute?.('class') || '';
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const abs = (url, base = location.href) => {
    try { return new URL(url, base).href; } catch { return ''; }
  };

  // Estima visibilidad en un documento inerte (DOMParser sin layout) revisando atributos y estilos en línea.
  function isInertVisible(el) {
    if (!el || el.hidden) return false;
    const style = el.getAttribute?.('style') || '';
    if (/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(style)) return false;
    return true;
  }

  // Devuelve una URL absoluta del mismo origen si el botón «Siguiente» es un enlace navegable distinto al actual.
  function sameOriginHref(el, base = location.href) {
    if (!el || el.closest?.('[disabled], .disabled, [aria-disabled="true"]')) return '';
    const link = el.localName === 'a' ? el : el.closest?.('a[href]');
    const raw = link?.getAttribute?.('href')?.trim() || '';
    if (!raw || raw.startsWith('#') || /^(javascript|data|mailto|tel):/i.test(raw)) return '';
    try {
      const target = new URL(raw, base);
      const current = new URL(base);
      if (!/^https?:$/.test(target.protocol) || target.origin !== location.origin) return '';
      target.hash = '';
      current.hash = '';
      if (target.href === current.href) return '';
      return target.href;
    } catch {
      return '';
    }
  }

  // Determina si una clase CSS es efímera o puramente de estilo (hashes CSS-in-JS, CSS Modules o Tailwind).
  // Criterio: no confiable = vacía, <2 caracteres, prefijos hash (css-/sc-/jsx-...), hashes mixtos con
  // dígitos, variantes con [:[]/!], o utilidades Tailwind; preserva clases semánticas y col-xs-6.
  function isUnreliableClass(cls) {
    if (!cls || cls.length < 2) return true;
    if (/[:[\]/!]/.test(cls)) return true;
    if (HASH_PREFIX_RE.test(cls) || CSS_MODULE_RE.test(cls)) return true;
    if (UTILITY_CLASS_RE.test(cls)) return true;
    const parts = cls.split('-');
    if (parts.length >= 2 && HASH_TOKEN_RE.test(parts[parts.length - 1]) && parts[parts.length - 1].length >= 6) {
      return true;
    }
    return false;
  }

  // Devuelve la primera clase confiable de un elemento para evitar agrupar por hashes o utilidades.
  function reliableClass(el) {
    for (const cls of el.classList || []) {
      if (!isUnreliableClass(cls)) return cls;
    }
    return '';
  }

  // Conserva tag.primeraClase cuando es confiable; usa otra clase confiable o solo tag como respaldo.
  function seg(el) {
    const first = el.classList?.[0] || '';
    if (first && !isUnreliableClass(first)) return `${el.localName}.${first}`;
    const rel = reliableClass(el);
    return rel ? `${el.localName}.${rel}` : el.localName;
  }

  // Genera una huella estructural basada en la secuencia de etiquetas hijas visibles (desciende 1 wrapper si aplica).
  function structKey(el, inert = false) {
    const isVis = inert ? isInertVisible : visible;
    const pickTags = (node) => [...node.children]
      .filter((c) => !SKIP.has(c.localName) && isVis(c))
      .slice(0, 12);

    let kids = pickTags(el);
    if (kids.length === 1 && /^(div|span)$/.test(kids[0].localName) && kids[0].children.length >= 2) {
      const hasDirectText = [...kids[0].childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!hasDirectText) kids = pickTags(kids[0]);
    }
    if (!kids.length) return '';
    return `${el.localName}~[${kids.map((c) => c.localName).join(',')}]`;
  }

  // Recolecta el documento principal y todos los ShadowRoot abiertos accesibles.
  function allRoots(start = document) {
    const roots = [start];
    const queue = [start];
    while (queue.length) {
      const root = queue.shift();
      const nodes = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (const el of nodes) {
        if (el.shadowRoot) {
          roots.push(el.shadowRoot);
          queue.push(el.shadowRoot);
        }
      }
    }
    return roots;
  }

  // Inyecta las reglas de resaltado dentro de un ShadowRoot abierto cuando se marca un elemento interno.
  function ensureHighlightStyle(root) {
    if (!root || root === document || root.querySelector('style[data-chalascrape-style]')) return;
    const style = document.createElement('style');
    style.setAttribute('data-chalascrape-style', '');
    style.textContent = OVERLAY_CSS;
    root.appendChild(style);
  }

  // Construye un selector CSS serializable; usa " >>> " para cruzar límites de Shadow DOM abierto.
  function cssPath(el) {
    const parts = [];
    let cur = el;
    while (cur) {
      const doc = cur.ownerDocument || document;
      const root = cur.getRootNode?.();
      const boundary = root && root !== doc && root.host ? root : doc;
      if (cur === doc.documentElement) break;
      if (cur.id && boundary.querySelectorAll('#' + CSS.escape(cur.id)).length === 1) {
        parts.unshift('#' + CSS.escape(cur.id));
        if (boundary !== doc && boundary.host) {
          return `${cssPath(boundary.host)} >>> ${parts.join('>')}`;
        }
        break;
      }
      const parent = cur.parentElement;
      if (!parent) {
        if (boundary !== doc && boundary.host) {
          return `${cssPath(boundary.host)} >>> ${parts.join('>')}`;
        }
        break;
      }
      const same = [...parent.children].filter((c) => c.localName === cur.localName);
      parts.unshift(cur.localName + (same.length > 1 ? `:nth-of-type(${same.indexOf(cur) + 1})` : ''));
      cur = parent;
    }
    return parts.join('>');
  }

  // Resuelve un selector serializado (simple o con " >>> " para Shadow DOM abierto).
  function queryDeep(sel, root = document) {
    if (!sel) return null;
    const segments = sel.split(' >>> ');
    let cur = root;
    for (let i = 0; i < segments.length; i++) {
      if (!cur?.querySelector) return null;
      let el = null;
      try {
        el = cur.querySelector(segments[i]);
      } catch {
        return null;
      }
      if (!el) return null;
      if (i === segments.length - 1) return el;
      cur = el.shadowRoot;
    }
    return null;
  }

  // Indica si un elemento representa una tabla o rejilla ARIA.
  function isAriaTable(el) {
    return ARIA_TABLE_ROLES.test((el?.getAttribute?.('role') || '').trim().toLowerCase());
  }

  // Devuelve las filas ARIA pertenecientes directamente a esta rejilla (sin mezclar sub-rejillas).
  function ariaRows(container) {
    return [...container.querySelectorAll('[role="row"]')].filter(
      (r) => r.closest('[role="table"], [role="grid"], [role="treegrid"]') === container
    );
  }

  // Extrae los nombres de columna desde las celdas role="columnheader" de una rejilla ARIA.
  function ariaTableHeads(container, inert = false) {
    const textOf = (node) => clean(inert ? node.textContent : node.innerText);
    const rows = ariaRows(container);
    const headRow = rows.find((r) => r.querySelector('[role="columnheader"]') && !r.querySelector(ARIA_CELL_SEL));
    if (headRow) {
      return [...headRow.querySelectorAll('[role="columnheader"]')].map(textOf);
    }
    const headers = [...container.querySelectorAll('[role="columnheader"]')].filter(
      (h) => h.closest('[role="table"], [role="grid"], [role="treegrid"]') === container
    );
    return headers.map(textOf);
  }

  // Cuenta iframes visibles de tamaño relevante pertenecientes a otro origen (inaccesibles bajo activeTab).
  function countCrossOriginIframes() {
    let count = 0;
    for (const root of allRoots()) {
      for (const frame of root.querySelectorAll('iframe')) {
        const r = frame.getBoundingClientRect();
        if (r.width < 180 || r.height < 100) continue;
        let blocked = false;
        try {
          blocked = !frame.contentDocument;
        } catch {
          blocked = true;
        }
        if (!blocked && frame.src) {
          try {
            const u = new URL(frame.src, location.href);
            if (/^https?:$/.test(u.protocol) && u.origin !== location.origin) blocked = true;
          } catch { /* url relativa o inválida */ }
        }
        if (blocked) count++;
      }
    }
    return count;
  }

  // Encuentra el primer contenedor interno con scroll vertical para desplazar listas virtualizadas.
  function findScrollableAncestor(el) {
    let cur = el;
    while (cur) {
      if (cur !== document.documentElement && cur !== document.body && cur.nodeType === 1) {
        const st = getComputedStyle(cur);
        if (/(auto|scroll|overlay)/.test(st.overflowY) && cur.scrollHeight > cur.clientHeight + 4) {
          return cur;
        }
      }
      cur = cur.parentElement || cur.getRootNode?.()?.host || null;
    }
    return null;
  }

  // Devuelve la URL del frame sin query ni hash para identificarlo aunque recargue con parámetros distintos.
  function cleanFrameUrl(win = window) {
    try {
      const u = new URL(win.location.href);
      return `${u.origin}${u.pathname}`;
    } catch {
      return '';
    }
  }

  // Devuelve la ruta CSS del iframe desde el documento superior (vacía en el documento principal).
  function getFrameSelector(win = window) {
    const parts = [];
    let cur = win;
    try {
      while (cur && cur !== cur.top && cur.frameElement) {
        parts.unshift(cssPath(cur.frameElement));
        cur = cur.parent;
      }
    } catch {
      return '';
    }
    return parts.join(' || ');
  }

  // Decodifica bytes HTML detectando BOM, charset en Content-Type o <meta>, con respaldo UTF-8.
  function decodeHtmlBytes(buffer, contentType = '') {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || 0);
    if (!bytes.length) return '';

    let charset = '';
    if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) charset = 'utf-8';
    else if (bytes[0] === 0xFF && bytes[1] === 0xFE) charset = 'utf-16le';
    else if (bytes[0] === 0xFE && bytes[1] === 0xFF) charset = 'utf-16be';

    if (!charset && contentType) {
      const m = String(contentType).match(/charset\s*=\s*["']?([^"';\s]+)/i);
      if (m) charset = m[1].trim();
    }

    if (!charset) {
      let head = '';
      try {
        head = new TextDecoder('iso-8859-1').decode(bytes.subarray(0, 4096));
      } catch {
        for (let i = 0; i < Math.min(bytes.length, 4096); i++) head += String.fromCharCode(bytes[i]);
      }
      const m1 = head.match(/<meta\b[^>]*\bcharset\s*=\s*["']?([^"';\s/>]+)/i);
      const m2 = head.match(/<meta\b[^>]*\bhttp-equiv\s*=\s*["']?content-type["']?[^>]*\bcontent\s*=\s*["'][^"']*charset\s*=\s*([^"';\s]+)/i);
      const m3 = head.match(/<meta\b[^>]*\bcontent\s*=\s*["'][^"']*charset\s*=\s*([^"';\s]+)[^>]*\bhttp-equiv\s*=\s*["']?content-type["']?/i);
      charset = (m1?.[1] || m2?.[1] || m3?.[1] || '').trim();
    }

    const chosen = charset || 'utf-8';
    try {
      return new TextDecoder(chosen).decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }

  window.__chalaScrapeDom = {
    SKIP,
    TABLE_PARTS,
    CLICKABLE,
    ARIA_CELL_SEL,
    clean,
    classOf,
    visible,
    isInertVisible,
    abs,
    sameOriginHref,
    decodeHtmlBytes,
    isUnreliableClass,
    reliableClass,
    seg,
    structKey,
    allRoots,
    ensureHighlightStyle,
    cssPath,
    queryDeep,
    isAriaTable,
    ariaRows,
    ariaTableHeads,
    countCrossOriginIframes,
    findScrollableAncestor,
    cleanFrameUrl,
    getFrameSelector,
  };
})();
