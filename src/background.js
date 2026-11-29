// ChalaScrape — service worker.
// El clic en el icono concede activeTab sobre esa pestaña y abre el panel lateral; si ya estaba
// abierto no lo cierra, así que un solo clic basta para darle acceso a otra pestaña.
// El comportamiento se guarda entre recargas: hay que apagar el "true" de versiones anteriores.
chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: false })?.catch(console.error);

const CSS_FILES = ['content/overlay.css'];
const CONTENT_FILES = ['content/dom.js', 'content/detector.js'];

chrome.action.onClicked.addListener((tab) => {
  // open() exige el gesto del usuario: debe llamarse aquí mismo, sin ningún await antes.
  if (chrome.sidePanel?.open) {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(console.error);
  } else {
    const firefoxSidebarOpen =
      globalThis.browser?.sidebarAction?.open || chrome.sidebarAction?.open;
    if (typeof firefoxSidebarOpen === 'function') {
      Promise.resolve(firefoxSidebarOpen()).catch(console.error);
    }
  }
  // activeTab se concede justo a esta pestaña: se anota para que el panel apunte a ella al cargar…
  chrome.storage?.session?.set({ clickedTab: tab.id });
  // …y si el panel ya estaba abierto, se le avisa directo (si aún no cargó, nadie escucha).
  chrome.runtime.sendMessage({ type: 'actionClicked', tabId: tab.id }).catch(() => {});
});

// Inyecta estilos y scripts del detector únicamente en los frames indicados.
async function injectIntoFrames(tabId, frameIds) {
  await chrome.scripting.insertCSS({ target: { tabId, frameIds }, files: CSS_FILES });
  await chrome.scripting.executeScript({ target: { tabId, frameIds }, files: CONTENT_FILES });
}

// Reenvía un mensaje a un frame concreto de la pestaña, inyectando bajo demanda si falta.
async function forwardToFrame(tabId, frameId, payload) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'ping' }, { frameId });
  } catch {
    await injectIntoFrames(tabId, [frameId]);
  }
  return chrome.tabs.sendMessage(tabId, payload, { frameId });
}

// Descubre todos los frames del mismo origen accesibles, inyecta solo en los faltantes y consulta todos.
async function broadcastAllFrames(tabId, payload) {
  const probe = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => Boolean(window.__chalaScrape),
  });
  const frameIds = probe.map((r) => r.frameId);
  const missingFrameIds = probe.filter((r) => r.result !== true).map((r) => r.frameId);
  if (missingFrameIds.length) {
    await injectIntoFrames(tabId, missingFrameIds);
  }
  const frames = await Promise.all(
    frameIds.map(async (frameId) => {
      const data = await chrome.tabs.sendMessage(tabId, payload, { frameId }).catch(() => null);
      return data ? { frameId, data } : null;
    })
  );
  return { frames: frames.filter(Boolean) };
}

// Puente panel lateral → pestaña: { toTab, frameId?, payload } o { toAllFrames, payload }.
// Los mensajes de la página hacia el panel (nextPicked, containerPicked) llegan directo al panel.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg?.toTab && !msg?.toAllFrames) return;
  if (sender.tab) { // solo páginas de la extensión pueden pedir reenvíos, no un content script
    sendResponse({ error: 'origen no permitido' });
    return;
  }
  const task = msg.toAllFrames
    ? broadcastAllFrames(msg.toAllFrames, msg.payload)
    : forwardToFrame(msg.toTab, msg.frameId ?? 0, msg.payload);
  task.then(sendResponse, (e) => sendResponse({ error: e.message }));
  return true;
});
