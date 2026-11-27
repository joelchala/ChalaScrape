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

  // Obtiene los ítems visibles de un contenedor según el tipo de clave (tabla, ARIA, huella o seg).
  function itemsOf(container, key) {
    if (container.localName === 'table') {
      return [...container.rows].filter((r) => r.querySelector('td')).filter(D.visible);
    }
    if (key === 'aria:row') {
      return D.ariaRows(container).filter((r) => r.querySelector(D.ARIA_CELL_SEL)).filter(D.visible);
    }
    if (key?.startsWith('~')) {
      const target = key.slice(1);
      return [...container.children]
        .filter((c) => !D.SKIP.has(c.localName) && D.structKey(c) === target)
        .filter(D.visible);
    }
    return [...container.children].filter((c) => D.seg(c) === key).filter(D.visible);
  }

  // Puntaje: cantidad × tamaño × parecido estructural. Favorece listados grandes y homogéneos
  // frente a menús (ítems pequeños) y secciones de página (pocas y muy distintas entre sí).
  function score(items) {
    const sample = items.slice(0, 20);
    let area = 0;
    let filled = 0;
    const sizes = [];
    for (const it of sample) {
      const r = it.getBoundingClientRect();
      area += r.width * r.height;
      if (D.clean(it.textContent) || it.querySelector('img')) filled++;
      sizes.push(it.getElementsByTagName('*').length + 1);
    }
    if (filled < sample.length / 2) return 0;
    const mean = sizes.reduce((a, b) => a + b, 0) / sizes.length;
    const sd = Math.sqrt(sizes.reduce((a, b) => a + (b - mean) ** 2, 0) / sizes.length);
    return items.length * Math.sqrt(area / sample.length) / (1 + sd / mean);
  }

  // Busca candidatos en el DOM principal y en todos los ShadowRoot abiertos accesibles.
  function findCandidates() {
    const out = [];
    for (const root of D.allRoots()) {
      for (const table of root.querySelectorAll('table')) {
        const items = itemsOf(table, 'tr');
        if (items.length >= 2) out.push({ container: table, key: 'tr', items });
      }
      for (const grid of root.querySelectorAll('[role="table"], [role="grid"], [role="treegrid"]')) {
        const items = itemsOf(grid, 'aria:row');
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
          const sk = D.structKey(c);
          if (sk) {
            const k = '~' + sk;
            structCounts[k] = (structCounts[k] || 0) + 1;
          }
        }

        const coveredSets = [];
        for (const key in segCounts) {
          if (segCounts[key] < 3) continue;
          const items = itemsOf(el, key);
          if (items.length >= 3) {
            out.push({ container: el, key, items });
            coveredSets.push(new Set(items));
          }
        }

        // Solo recurre a la huella estructural si no está ya cubierto por una clase confiable equivalente.
        for (const key in structCounts) {
          if (structCounts[key] < 3) continue;
          const items = itemsOf(el, key);
          if (items.length < 3) continue;
          const alreadyCovered = coveredSets.some(
            (set) => set.size === items.length && items.every((it) => set.has(it))
          );
          if (!alreadyCovered) out.push({ container: el, key, items });
        }
      }
    }
    for (const c of out) c.score = score(c.items);
    return out.filter((c) => c.score > 0).sort((a, b) => b.score - a.score).slice(0, 12);
  }

  const describe = (c) => ({ sel: D.cssPath(c.container), key: c.key, score: c.score || 0 });

  // Reubica el grupo tras una navegación o scroll (soporta Shadow DOM abierto vía queryDeep).
  function resolve(group) {
    if (!group) return null;
    let container = null;
    try { container = D.queryDeep(group.sel); } catch { /* selector inválido en esta página */ }
    if (container) {
      const items = itemsOf(container, group.key);
      if (items.length) return { container, key: group.key, items };
    }
    if (group.strict) return null;
    const all = findCandidates();
    return all.find((c) => c.key === group.key) || all[0] || null;
  }

  // ---------- Extracción ----------

  const imgSrc = (img) => {
    const s = img.getAttribute('data-src') || img.currentSrc || img.getAttribute('src') || '';
    return s.startsWith('data:') ? '' : s && D.abs(s);
  };
  const linkHref = (a) => (/^(javascript|data):/i.test(a.getAttribute('href')) ? '' : a.href);

  // Recorre un ítem (y su shadowRoot abierto si tiene) emitiendo clave estable, nombre sugerido y valor.
  function walk(el, path, put, cls = '') {
    if (D.SKIP.has(el.localName) || !el.checkVisibility()) return;
    const rel = D.reliableClass(el);
    cls = rel || cls;
    const name = D.clean((cls || el.localName).replace(/[-_]+/g, ' '));
    if (el.localName === 'img') return put(path + '@src', `${name} (${t('colImage')})`, imgSrc(el));

    if (el.shadowRoot) {
      const nth = {};
      for (const child of el.shadowRoot.children) {
        if (D.SKIP.has(child.localName)) continue;
        const s = D.seg(child);
        nth[s] = (nth[s] || 0) + 1;
        walk(child, `${path}>>>${s}${nth[s] > 1 ? ':' + nth[s] : ''}`, put, cls);
      }
    }

    if ([...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) {
      put(path, name, D.clean(el.innerText));
      el.querySelectorAll('a[href], img').forEach((d, i) => (d.localName === 'img'
        ? put(`${path}@src${i}`, `${name} (${t('colImage')})`, imgSrc(d))
        : put(`${path}@href${i}`, `${name} (${t('colLink')})`, linkHref(d))));
    } else {
      const nth = {};
      for (const child of el.children) {
        const s = D.seg(child);
        nth[s] = (nth[s] || 0) + 1;
        walk(child, `${path}>${s}${nth[s] > 1 ? ':' + nth[s] : ''}`, put, cls);
      }
    }
    if (el.localName === 'a' && el.hasAttribute('href')) put(path + '@href', `${name} (${t('colLink')})`, linkHref(el));
  }

  function tableHeads(table) {
    const row = table.tHead?.rows[0] || [...table.rows].find((r) => !r.querySelector('td'));
    return row ? [...row.cells].map((c) => D.clean(c.innerText)) : [];
  }

  function extract(c) {
    const heads = isTable(c) ? tableHeads(c.container) : isAria(c) ? D.ariaTableHeads(c.container) : null;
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
          put('c' + i, name, D.clean(cell.innerText));
          if (a) put(`c${i}@href`, `${name} (${t('colLink')})`, linkHref(a));
          if (img) put(`c${i}@src`, `${name} (${t('colImage')})`, imgSrc(img));
        });
      } else {
        walk(item, '', put);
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

  const nextLabel = (el) => D.clean(el.innerText || el.value || el.getAttribute('aria-label') || el.title).slice(0, 80);

  function findNext(d) {
    let el = null;
    try { el = D.queryDeep(d.sel); } catch { /* selector inválido */ }
    if (el && nextLabel(el) === d.label) return el;
    for (const root of D.allRoots()) {
      const match = [...root.querySelectorAll(d.tag)]
        .filter((e) => D.classOf(e) === d.cls && nextLabel(e) === d.label)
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
    if (handler) reply(handler(msg));
  });
})();
