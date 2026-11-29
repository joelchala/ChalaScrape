// ChalaScrape — detección de patrones repetitivos, resaltado, selección manual y extracción.
// Se inyecta bajo demanda desde background.js (activeTab); no corre en ninguna página por defecto.
(() => {
  if (window.__chalaScrape) return;
  window.__chalaScrape = true;

  const D = window.__chalaScrapeDom;
  const t = (k) => chrome.i18n.getMessage(k);

  // ---------- Detección ----------

  const isTable = (c) => c.container.localName === 'table';
  const isAria = (c) => c.key === 'aria:row';

  // Extrae texto normalizado evitando nodos ocultos en DOM vivo y omitiendo script/style en DOMParser.
  function nodeText(el, inert = false) {
    if (!el) return '';
    if (!inert) return D.clean(el.innerText);
    if (!el.querySelector?.('script, style, noscript')) return D.clean(el.textContent);
    const clone = el.cloneNode(true);
    clone.querySelectorAll('script, style, noscript').forEach((n) => n.remove());
    return D.clean(clone.textContent);
  }

  // Obtiene los ítems visibles de un contenedor según el tipo de clave (tabla, ARIA, huella o seg).
  function itemsOf(container, key, inert = false) {
    const isVis = inert ? D.isInertVisible : D.visible;
    if (container.localName === 'table') {
      return [...container.rows].filter((r) => r.querySelector('td')).filter(isVis);
    }
    if (key === 'aria:row') {
      return D.ariaRows(container).filter((r) => r.querySelector(D.ARIA_CELL_SEL)).filter(isVis);
    }
    if (key?.startsWith('~')) {
      const target = key.slice(1);
      return [...container.children]
        .filter((c) => !D.SKIP.has(c.localName) && D.structKey(c, inert) === target)
        .filter(isVis);
    }
    return [...container.children].filter((c) => D.seg(c) === key).filter(isVis);
  }

  // Puntaje: cantidad × tamaño × parecido estructural. Favorece listados grandes y homogéneos
  // frente a menús (ítems pequeños) y secciones de página (pocas y muy distintas entre sí).
  function score(items, inert = false) {
    const sample = items.slice(0, 20);
    let area = 0;
    let filled = 0;
    const sizes = [];
    for (const it of sample) {
      if (inert) {
        area += 10000;
      } else {
        const r = it.getBoundingClientRect();
        area += r.width * r.height;
      }
      if (D.clean(it.textContent) || it.querySelector('img')) filled++;
      sizes.push(it.getElementsByTagName('*').length + 1);
    }
    if (filled < sample.length / 2) return 0;
    const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length;
    const sd = Math.sqrt(sizes.reduce((a, b) => a + (b - mean) ** 2, 0) / sizes.length);
    return items.length * Math.sqrt(area / sample.length) / (1 + sd / mean);
  }

  // Busca candidatos en el documento indicado (vivo o inerte) y sus ShadowRoot abiertos accesibles.
  function findCandidates(rootDoc = document, inert = false) {
    const out = [];
    for (const root of D.allRoots(rootDoc)) {
      for (const table of root.querySelectorAll('table')) {
        const items = itemsOf(table, 'tr', inert);
        if (items.length >= 2) out.push({ container: table, key: 'tr', items });
      }
      for (const grid of root.querySelectorAll('[role="table"], [role="grid"], [role="treegrid"]')) {
        const items = itemsOf(grid, 'aria:row', inert);
        if (items.length >= 2) out.push({ container: grid, key: 'aria:row', items });
      }
      for (const el of root.querySelectorAll('*')) {
        if (el.children.length < 3 || D.SKIP.has(el.localName) || D.TABLE_PARTS.test(el.localName)) continue;
        if (D.isAriaTable(el)) continue;

        const segCounts = {};
        const structCounts = {};
        for (const c of el.children) {
          if (D.SKIP.has(c.localName)) continue;
          const hasReliable = c.classList.length === 0 || Boolean(D.reliableClass(c));
          if (hasReliable) {
            const k = D.seg(c);
            segCounts[k] = (segCounts[k] || 0) + 1;
          }
          const sk = D.structKey(c, inert);
          if (sk) {
            const k = '~' + sk;
            structCounts[k] = (structCounts[k] || 0) + 1;
          }
        }

        const coveredSets = [];
        for (const key in segCounts) {
          if (segCounts[key] < 3) continue;
          const items = itemsOf(el, key, inert);
          if (items.length >= 3) {
            out.push({ container: el, key, items });
            coveredSets.push(new Set(items));
          }
        }

        // Solo recurre a la huella estructural si no está ya cubierto por una clase confiable equivalente.
        for (const key in structCounts) {
          if (structCounts[key] < 3) continue;
          const items = itemsOf(el, key, inert);
          if (items.length < 3) continue;
          const alreadyCovered = coveredSets.some(
            (set) => set.size === items.length && items.every((it) => set.has(it))
          );
          if (!alreadyCovered) out.push({ container: el, key, items });
        }
      }
    }
    for (const c of out) c.score = score(c.items, inert);
    return out.filter((c) => c.score > 0).sort((a, b) => b.score - a.score).slice(0, 12);
  }

  const describe = (c) => ({ sel: D.cssPath(c.container), key: c.key, score: c.score || 0 });

  // Reubica el grupo tras una navegación, scroll o carga por fetch (soporta documento inerte).
  function resolve(group, rootDoc = document, inert = false) {
    if (!group) return null;
    let container = null;
    try { container = D.queryDeep(group.sel, rootDoc); } catch { /* selector inválido en esta página */ }
    if (container) {
      const items = itemsOf(container, group.key, inert);
      if (items.length) return { container, key: group.key, items };
    }
    if (group.strict) return null;
    const all = findCandidates(rootDoc, inert);
    return all.find((c) => c.key === group.key) || all[0] || null;
  }

  // ---------- Extracción ----------

  const imgSrc = (img, baseUrl = location.href) => {
    const s = img.getAttribute('data-src') || img.currentSrc || img.getAttribute('src') || '';
    return s.startsWith('data:') ? '' : s && D.abs(s, baseUrl);
  };
  const linkHref = (a, baseUrl = null) => {
    const raw = a.getAttribute('href') || '';
    if (!raw || /^(javascript|data):/i.test(raw)) return '';
    return baseUrl ? D.abs(raw, baseUrl) : a.href;
  };

  // Recorre un ítem (y su shadowRoot abierto si tiene) emitiendo clave estable, nombre sugerido y valor.
  function walk(el, path, put, cls = '', opts = {}) {
    const inert = Boolean(opts.inert);
    const vis = inert ? D.isInertVisible(el) : el.checkVisibility();
    if (D.SKIP.has(el.localName) || !vis) return;
    const rel = D.reliableClass(el);
    cls = rel || cls;
    const name = D.clean((cls || el.localName).replace(/[-_]+/g, ' '));
    const baseUrl = inert ? (opts.baseUrl || location.href) : null;
    if (el.localName === 'img') return put(path + '@src', `${name} (${t('colImage')})`, imgSrc(el, opts.baseUrl));

    if (el.shadowRoot) {
      const nth = {};
      for (const child of el.shadowRoot.children) {
        if (D.SKIP.has(child.localName)) continue;
        const s = D.seg(child);
        nth[s] = (nth[s] || 0) + 1;
        walk(child, `${path}>>>${s}${nth[s] > 1 ? ':' + nth[s] : ''}`, put, cls, opts);
      }
    }

    if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) {
      put(path, name, nodeText(el, inert));
      el.querySelectorAll('a[href], img').forEach((d, i) => (d.localName === 'img'
        ? put(`${path}@src${i}`, `${name} (${t('colImage')})`, imgSrc(d, opts.baseUrl))
        : put(`${path}@href${i}`, `${name} (${t('colLink')})`, linkHref(d, baseUrl))));
    } else {
      const nth = {};
      for (const child of el.children) {
        const s = D.seg(child);
        nth[s] = (nth[s] || 0) + 1;
        walk(child, `${path}>${s}${nth[s] > 1 ? ':' + nth[s] : ''}`, put, cls, opts);
      }
    }
    if (el.localName === 'a' && el.hasAttribute('href')) {
      put(path + '@href', `${name} (${t('colLink')})`, linkHref(el, baseUrl));
    }
  }

  function tableHeads(table, inert = false) {
    const row = table.tHead?.rows[0] || [...table.rows].find((r) => !r.querySelector('td'));
    return row ? [...row.cells].map((c) => nodeText(c, inert)) : [];
  }

  function extract(c, opts = {}) {
    const inert = Boolean(opts.inert);
    const baseUrl = opts.baseUrl || location.href;
    const heads = isTable(c) ? tableHeads(c.container, inert) : isAria(c) ? D.ariaTableHeads(c.container, inert) : null;
    const cols = new Map();
    const recs = c.items.map((item) => {
      const rec = {};
      const put = (key, name, val) => {
        if (!val || key in rec) return;
        rec[key] = val;
        if (!cols.has(key)) cols.set(key, name);
      };
      if (heads) {
        const cells = isTable(c) ? [...item.cells] : [...item.querySelectorAll(D.ARIA_CELL_SEL)];
        cells.forEach((cell, i) => {
          const name = heads[i] || `${t('colDefault')} ${i + 1}`;
          const a = cell.querySelector('a[href]');
          const img = cell.querySelector('img');
          put('c' + i, name, nodeText(cell, inert));
          if (a) put(`c${i}@href`, `${name} (${t('colLink')})`, linkHref(a, inert ? baseUrl : null));
          if (img) put(`c${i}@src`, `${name} (${t('colImage')})`, imgSrc(img, baseUrl));
        });
      } else {
        walk(item, '', put, '', opts);
      }
      return rec;
    });
    const keys = [...cols.keys()];
    return {
      cols: keys.map((key) => ({ key, name: cols.get(key) })),
      rows: recs.map((rec) => keys.map((k) => rec[k] || '')),
    };
  }

  // ---------- Resaltado ----------

  function highlight(c) {
    for (const root of D.allRoots()) {
      root.querySelectorAll('[data-chalascrape]').forEach((e) => e.removeAttribute('data-chalascrape'));
    }
    if (!c) return;
    D.ensureHighlightStyle(c.container.getRootNode());
    c.container.setAttribute('data-chalascrape', 'container');
    c.items.forEach((e) => e.setAttribute('data-chalascrape', 'item'));
  }

  // ---------- Botón "Siguiente" y Selección manual de contenedor ----------

  const nextLabel = (el, inert = false) => {
    const txt = nodeText(el, inert) || D.clean(el.value || el.getAttribute?.('aria-label') || el.title);
    return txt.slice(0, 80);
  };

  function findNext(d, rootDoc = document, inert = false) {
    if (!d) return null;
    let el = null;
    try { el = D.queryDeep(d.sel, rootDoc); } catch { /* selector inválido */ }
    if (el && nextLabel(el, inert) === d.label) return el;
    for (const root of D.allRoots(rootDoc)) {
      const match = [...root.querySelectorAll(d.tag)]
        .filter((e) => D.classOf(e) === d.cls && nextLabel(e, inert) === d.label)
        .pop();
      if (match) return match;
    }
    return null;
  }

  // Infiere un candidato repetitivo (tabla, ARIA o lista) a partir del nodo pulsado manualmente.
  function inferContainerFromTarget(target) {
    const tbl = target.closest?.('table');
    if (tbl) {
      const items = itemsOf(tbl, 'tr');
      if (items.length >= 2) return { container: tbl, key: 'tr', items };
    }
    const aria = target.closest?.('[role="table"], [role="grid"], [role="treegrid"]');
    if (aria) {
      const items = itemsOf(aria, 'aria:row');
      if (items.length >= 2) return { container: aria, key: 'aria:row', items };
    }
    let cur = target;
    while (cur && cur !== document.documentElement) {
      if (cur.localName === 'table') {
        const items = itemsOf(cur, 'tr');
        if (items.length >= 2) return { container: cur, key: 'tr', items };
      }
      if (D.isAriaTable(cur)) {
        const items = itemsOf(cur, 'aria:row');
        if (items.length >= 2) return { container: cur, key: 'aria:row', items };
      }
      const parent = cur.parentElement;
      if (parent && parent !== document.body && !/^(td|th|tr|thead|tbody|tfoot)$/.test(cur.localName)) {
        const segK = (cur.classList.length === 0 || D.reliableClass(cur)) ? D.seg(cur) : null;
        if (segK) {
          const items = itemsOf(parent, segK);
          if (items.length >= 2) return { container: parent, key: segK, items };
        }
        const sk = D.structKey(cur);
        if (sk) {
          const items = itemsOf(parent, '~' + sk);
          if (items.length >= 2) return { container: parent, key: '~' + sk, items };
        }
      }
      if (cur.children?.length >= 2 && !/^(tr|thead|tbody|tfoot)$/.test(cur.localName)) {
        const bySeg = {};
        for (const ch of cur.children) {
          if (D.SKIP.has(ch.localName)) continue;
          const k = D.seg(ch);
          bySeg[k] = (bySeg[k] || 0) + 1;
        }
        const bestKey = Object.keys(bySeg).sort((a, b) => bySeg[b] - bySeg[a])[0];
        if (bestKey && bySeg[bestKey] >= 2) {
          const items = itemsOf(cur, bestKey);
          if (items.length >= 2) return { container: cur, key: bestKey, items };
        }
      }
      cur = parent || cur.getRootNode?.()?.host || null;
    }
    return null;
  }

  let stopPick = null;

  function startPick() {
    stopPick?.();
    let last = null;
    const mark = (el) => {
      last?.removeAttribute('data-chalascrape-pick');
      last = el;
      if (el) {
        D.ensureHighlightStyle(el.getRootNode());
        el.setAttribute('data-chalascrape-pick', '');
      }
    };
    const finish = (next) => {
      stopPick?.();
      chrome.runtime.sendMessage({ type: 'nextPicked', next }).catch(() => {});
    };
    const rawTarget = (e) => e.composedPath?.()[0] || e.target;
    const over = (e) => {
      const tEl = rawTarget(e);
      mark(tEl.closest?.(D.CLICKABLE) || tEl);
    };
    const click = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const tEl = rawTarget(e);
      const el = tEl.closest?.(D.CLICKABLE) || tEl;
      finish({ sel: D.cssPath(el), tag: el.localName, cls: D.classOf(el), label: nextLabel(el) });
    };
    const key = (e) => e.key === 'Escape' && finish(null);
    stopPick = () => {
      mark(null);
      document.removeEventListener('mouseover', over, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key, true);
      stopPick = null;
    };
    document.addEventListener('mouseover', over, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key, true);
    return { ok: true };
  }

  // Activa el modo de selección manual de contenedor reutilizando captura y cancelación con Escape.
  function startPickContainer() {
    stopPick?.();
    let last = null;
    const mark = (el) => {
      last?.removeAttribute('data-chalascrape-pick');
      last = el;
      if (el) {
        D.ensureHighlightStyle(el.getRootNode());
        el.setAttribute('data-chalascrape-pick', '');
      }
    };
    const finish = (payload) => {
      stopPick?.();
      chrome.runtime.sendMessage({ type: 'containerPicked', ...payload }).catch(() => {});
    };
    const over = (e) => {
      const target = e.composedPath?.()[0] || e.target;
      const cand = inferContainerFromTarget(target);
      mark(cand?.container || target);
    };
    const click = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      const target = e.composedPath?.()[0] || e.target;
      const cand = inferContainerFromTarget(target);
      if (!cand) return finish({ group: null, failed: true });
      highlight(cand);
      cand.items[0]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      finish({
        group: { ...describe(cand), frameSel: D.getFrameSelector(), frameUrl: D.cleanFrameUrl() },
        ...extract(cand),
      });
    };
    const key = (e) => e.key === 'Escape' && finish({ group: null, failed: false });
    stopPick = () => {
      mark(null);
      document.removeEventListener('mouseover', over, true);
      document.removeEventListener('click', click, true);
      document.removeEventListener('keydown', key, true);
      stopPick = null;
    };
    document.addEventListener('mouseover', over, true);
    document.addEventListener('click', click, true);
    document.addEventListener('keydown', key, true);
    return { ok: true };
  }

  // ---------- Mensajes ----------

  let cands = [];
  let idx = 0;

  function show() {
    const c = cands[idx];
    highlight(c);
    if (!c) return { total: 0, index: 0, group: null, cols: [], rows: [] };
    c.items[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
    return { total: cands.length, index: idx, group: describe(c), ...extract(c) };
  }

  let fetchController = null;

  // Detecta páginas de desafío anti-bot/Cloudflare cuando el HTML devuelto no contiene filas reales.
  function isChallengePage(doc) {
    if (!doc) return false;
    if (doc.querySelector('#cf-challenge-running, form#challenge-form, [data-ray], .cf-browser-verification')) {
      return true;
    }
    const title = D.clean(doc.title || '');
    const sample = D.clean(doc.body?.textContent || '').slice(0, 600);
    return /just a moment|checking your browser|attention required|verify you are human|ddos-guard/i.test(
      `${title} ${sample}`
    );
  }

  // Descarga una página del mismo origen con cookies de sesión y la analiza de forma inerte sin navegar.
  async function fetchSameOriginPage({ url, group, next }) {
    let parsedUrl = null;
    try {
      parsedUrl = new URL(url, location.href);
    } catch {
      return { crossOrigin: true };
    }
    if (!/^https?:$/.test(parsedUrl.protocol) || parsedUrl.origin !== location.origin) {
      return { crossOrigin: true };
    }

    fetchController?.abort();
    const controller = new AbortController();
    fetchController = controller;

    let res = null;
    try {
      res = await fetch(parsedUrl.href, { credentials: 'same-origin', signal: controller.signal });
    } catch (err) {
      if (err?.name === 'AbortError') return { aborted: true };
      return { error: err?.message || 'Error de red' };
    } finally {
      if (fetchController === controller) fetchController = null;
    }

    if (res.status === 429 || res.status === 403) {
      return { blocked: true, status: res.status, retryAfter: res.headers?.get('retry-after') || '' };
    }
    if (!res.ok) return { httpError: true, status: res.status };

    const finalUrl = res.url || parsedUrl.href;
    try {
      const resolvedFinal = new URL(finalUrl, location.href);
      if (!/^https?:$/.test(resolvedFinal.protocol) || resolvedFinal.origin !== location.origin) {
        return { crossOriginRedirect: true, status: res.status };
      }
    } catch {
      return { crossOriginRedirect: true, status: res.status };
    }

    const buffer = await res.arrayBuffer();
    const html = D.decodeHtmlBytes(buffer, res.headers?.get('content-type') || '');
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const c = resolve(group, doc, true);
    const extracted = c ? extract(c, { inert: true, baseUrl: finalUrl }) : { cols: [], rows: [] };
    if (extracted.rows.length === 0 && isChallengePage(doc)) {
      return { blocked: true, challenge: true, status: res.status };
    }
    const nextEl = next ? findNext(next, doc, true) : null;
    const nextHref = nextEl ? D.sameOriginHref(nextEl, finalUrl) : '';
    return { ...extracted, nextHref, fetchedUrl: finalUrl, status: res.status };
  }

  const handlers = {
    ping: () => true,
    detect: () => {
      cands = findCandidates();
      idx = 0;
      return show();
    },
    detectAll: () => {
      const started = performance.now();
      cands = findCandidates();
      const elapsedMs = Math.round((performance.now() - started) * 100) / 100;
      return {
        candidates: cands.map((c, index) => ({ ...describe(c), index })),
        crossOriginIframes: D.countCrossOriginIframes(),
        frameSel: D.getFrameSelector(),
        frameUrl: D.cleanFrameUrl(),
        elapsedMs,
      };
    },
    frameInfo: () => ({
      frameSel: D.getFrameSelector(),
      frameUrl: D.cleanFrameUrl(),
      readyState: document.readyState,
    }),
    selectGroup: ({ group }) => {
      const c = resolve(group);
      highlight(c);
      if (!c) return { group: null, cols: [], rows: [] };
      c.items[0].scrollIntoView({ block: 'center', behavior: 'smooth' });
      return { group: describe(c), ...extract(c) };
    },
    cycle: () => {
      cands = findCandidates();
      idx = cands.length ? (idx + 1) % cands.length : 0;
      return show();
    },
    extract: ({ group }) => {
      const c = resolve(group);
      highlight(c);
      return c ? extract(c) : { cols: [], rows: [] };
    },
    clear: () => {
      fetchController?.abort();
      fetchController = null;
      stopPick?.();
      highlight(null);
      return { ok: true };
    },
    pickNext: startPick,
    pickContainer: startPickContainer,
    cancelPick: () => {
      stopPick?.();
      return { ok: true };
    },
    inspectNext: ({ next }) => {
      const el = findNext(next);
      if (!el || el.closest('[disabled], .disabled, [aria-disabled="true"]')) return { done: true, href: '' };
      return { done: false, href: D.sameOriginHref(el, location.href), currentUrl: location.href };
    },
    abortFetch: () => {
      fetchController?.abort();
      fetchController = null;
      return { ok: true };
    },
    fetchPage: fetchSameOriginPage,
    clickNext: ({ next }) => {
      const el = findNext(next);
      if (!el || el.closest('[disabled], .disabled, [aria-disabled="true"]')) return { done: true };
      el.click();
      return { ok: true };
    },
    scroll: ({ group }) => {
      const c = resolve(group);
      const scroller = c && D.findScrollableAncestor(c.container);
      if (scroller) {
        const step = Math.max(Math.round(scroller.clientHeight * 0.7), 200);
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        scroller.scrollTop = Math.min(maxTop, scroller.scrollTop + step);
        scroller.dispatchEvent(new Event('scroll'));
        return { ok: true };
      }
      c?.items.at(-1)?.scrollIntoView({ block: 'end' });
      window.scrollTo(0, document.documentElement.scrollHeight);
      return { ok: true };
    },
  };

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    const handler = handlers[msg?.type];
    if (!handler) return;
    const out = handler(msg);
    if (out && typeof out.then === 'function') {
      out.then(reply, (err) => reply({ error: err?.message || 'Error inesperado' }));
      return true;
    }
    reply(out);
  });
})();
