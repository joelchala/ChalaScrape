/*
 * Archivo: verify_smoke.mjs
 * Autor: Joel Chala
 * Versión: 1.0
 * Descripción: Ejecuta tests/smoke.html en Chrome headless vía CDP y valida la salida completa.
 * Ruta: ChalaScrape/tests/verify_smoke.mjs
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

// Levanta un servidor HTTP estático de solo lectura sobre la raíz del repositorio.
async function startStaticServer(rootDir) {
  const server = http.createServer((req, res) => {
    const clean = decodeURIComponent((req.url || '/').split('?')[0]).replace(/^\/+/, '');
    const full = path.resolve(rootDir, clean);
    if (!full.startsWith(rootDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

// Crea un cliente CDP mínimo sobre las tuberías 3 (entrada) y 4 (salida) del proceso de Chrome.
function createCdpClient(inPipe, outPipe) {
  let buf = Buffer.alloc(0);
  let nextId = 1;
  const pending = new Map();

  outPipe.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const idx = buf.indexOf(0);
      if (idx < 0) break;
      const msg = JSON.parse(buf.subarray(0, idx).toString('utf8'));
      buf = buf.subarray(idx + 1);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      }
    }
  });

  return (method, params = {}, sessionId) => new Promise((res, rej) => {
    const id = nextId++;
    pending.set(id, { res, rej });
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    inPipe.write(JSON.stringify(payload) + '\0');
  });
}

// Ejecuta tests/smoke.html dentro de Chrome headless hasta recibir PASS/FAIL o agotar el tiempo.
async function runSmoke(rootDir, chromeExe) {
  const server = await startStaticServer(rootDir);
  const { port } = server.address();
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chala-smoke-'));
  const chrome = spawn(chromeExe, [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    `--user-data-dir=${userDir}`,
    '--remote-debugging-pipe',
    `http://127.0.0.1:${port}/tests/smoke.html`,
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });

  chrome.stderr.on('data', (chunk) => process.stderr.write(chunk));
  const send = createCdpClient(chrome.stdio[3], chrome.stdio[4]);

  try {
    let target = null;
    for (let i = 0; i < 40; i++) {
      const { targetInfos } = await send('Target.getTargets');
      target = targetInfos.find((info) => info.type === 'page' && info.url.includes('smoke.html'));
      if (target) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!target) throw new Error('No se encontró la pestaña de tests/smoke.html');

    const { sessionId } = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    await send('Runtime.enable', {}, sessionId);

    let outText = '';
    for (let i = 0; i < 120; i++) {
      const ev = await send(
        'Runtime.evaluate',
        {
          expression: '({ title: document.title, out: document.getElementById("out")?.textContent || "" })',
          returnByValue: true,
        },
        sessionId,
      );
      const val = ev?.result?.value || {};
      outText = val.out || '';
      if (val.title?.includes('PASS') || val.title?.includes('FAIL') || outText) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    return outText;
  } finally {
    chrome.kill();
    server.close();
    try {
      fs.rmSync(userDir, { recursive: true, force: true });
    } catch {}
  }
}

// Punto de entrada CLI: permite pasar la ruta al navegador como primer argumento opcional.
async function main() {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const chromeExe = process.argv[2] || DEFAULT_CHROME;
  const outText = await runSmoke(rootDir, chromeExe);
  console.log('SMOKE RESULT:\n' + outText);
  if (!outText.includes('TODO OK')) process.exitCode = 1;
}

main();
