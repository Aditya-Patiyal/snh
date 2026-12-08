// StateSync server: static file host + WebSocket sync endpoint.
// No framework — plain node:http and the `ws` package.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { WebSocketServer } from 'ws';
import { getWorkspace } from './store.js';

const PORT = Number(process.env.PORT || 3000);
const DIST = path.resolve('dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

// ---- live connections -------------------------------------------------------

/** @type {Map<import('ws').WebSocket, {ws:string,user:string,dev:string,tab:string,deviceName:string,route?:string}>} */
const clients = new Map();

function send(sock, msg) {
  if (sock.readyState === sock.OPEN) sock.send(JSON.stringify(msg));
}

function peers(wsId, except) {
  return [...clients].filter(([s, c]) => c.ws === wsId && s !== except).map(([s]) => s);
}

function presence(wsId) {
  const ws = getWorkspace(wsId);
  const online = new Map();
  for (const c of clients.values()) {
    if (c.ws !== wsId) continue;
    const cur = online.get(c.dev) || { tabs: 0 };
    online.set(c.dev, { ...cur, tabs: cur.tabs + 1, route: c.route ?? cur.route });
  }
  const devices = Object.entries(ws.devices).map(([dev, d]) => ({
    dev,
    user: d.user,
    deviceName: d.deviceName,
    lastSeen: d.lastSeen,
    online: online.has(dev),
    tabs: online.get(dev)?.tabs ?? 0,
    route: online.get(dev)?.route ?? d.route ?? null,
  }));
  const msg = { t: 'presence', devices };
  for (const [s, c] of clients) if (c.ws === wsId) send(s, msg);
}

// ---- HTTP -------------------------------------------------------------------

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');

  if (url.pathname === '/api/health') return json(res, 200, { ok: true, clients: clients.size });

  if (url.pathname === '/api/reset' && req.method === 'POST') {
    const id = url.searchParams.get('ws') || 'demo';
    const ws = getWorkspace(id);
    ws.reset();
    for (const s of peers(id)) send(s, { t: 'reset' });
    return json(res, 200, { ok: true });
  }

  // Static files (production build) with SPA fallback.
  if (!fs.existsSync(DIST)) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    return res.end('StateSync server running. In development open http://localhost:5173');
  }
  let file = path.join(DIST, decodeURIComponent(url.pathname));
  if (!file.startsWith(DIST)) return json(res, 403, { error: 'forbidden' });
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  const ext = path.extname(file);
  const headers = { 'content-type': MIME[ext] || 'application/octet-stream' };
  // Hashed assets are immutable; the shell and service worker must revalidate.
  headers['cache-control'] = file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
});

// ---- WebSocket sync protocol ------------------------------------------------
//
//  client → server   hello   { ws, user, dev, tab, deviceName, since }
//  server → client   welcome { ops (delta since `since`), seq, role }
//  client → server   push    { id, ops }
//  server → client   ack     { id, seq, rejected[] }
//  server → client   ops     { ops, seq }          (someone else changed something)
//  client → server   where   { route }             (presence: what you're looking at)
//  server → client   presence{ devices[] }

const wss = new WebSocketServer({ server, path: '/sync', maxPayload: 4 * 1024 * 1024 });

wss.on('connection', (sock) => {
  sock.isAlive = true;
  sock.on('pong', () => (sock.isAlive = true));

  sock.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.t === 'hello') {
      const user = String(msg.user || '').trim().slice(0, 40);
      const wsId = String(msg.ws || 'demo').trim().slice(0, 40) || 'demo';
      if (!user || !msg.dev) return sock.close(4000, 'bad hello');
      const info = { ws: wsId, user, dev: String(msg.dev), tab: String(msg.tab || ''), deviceName: String(msg.deviceName || 'Device').slice(0, 60) };
      clients.set(sock, info);
      const ws = getWorkspace(wsId);
      ws.touchDevice(info.dev, { deviceName: info.deviceName, user });
      const granted = ws.admit(user);
      for (const s of peers(wsId, sock)) if (granted.length) send(s, { t: 'ops', ops: granted, seq: ws.seq });
      send(sock, { t: 'welcome', ops: ws.since(Number(msg.since) || 0), seq: ws.seq, full: !msg.since });
      presence(wsId);
      return;
    }

    if (msg.t === 'ping') return send(sock, { t: 'pong' });

    const c = clients.get(sock);
    if (!c) return;
    const ws = getWorkspace(c.ws);

    if (msg.t === 'push' && Array.isArray(msg.ops)) {
      const { accepted, serverOps, rejected } = ws.applyBatch(c.user, msg.ops);
      const fanout = [...accepted, ...serverOps];
      if (fanout.length) for (const s of peers(c.ws, sock)) send(s, { t: 'ops', ops: fanout, seq: ws.seq });
      if (serverOps.length) send(sock, { t: 'ops', ops: serverOps, seq: ws.seq });
      send(sock, { t: 'ack', id: msg.id, seq: ws.seq, rejected });
      return;
    }

    if (msg.t === 'where') {
      c.route = String(msg.route || '').slice(0, 120);
      ws.touchDevice(c.dev, { route: c.route });
      presence(c.ws);
    }
  });

  sock.on('close', () => {
    const c = clients.get(sock);
    clients.delete(sock);
    if (c) {
      getWorkspace(c.ws).touchDevice(c.dev, {});
      presence(c.ws);
    }
  });
});

// Drop sockets that silently died (phone locked, Wi-Fi gone) so presence stays honest.
setInterval(() => {
  for (const sock of wss.clients) {
    if (!sock.isAlive) {
      sock.terminate();
      continue;
    }
    sock.isAlive = false;
    sock.ping();
  }
}, 10_000);

server.listen(PORT, () => {
  const lan = Object.values(os.networkInterfaces())
    .flat()
    .find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  console.log(`\n  StateSync server  →  http://localhost:${PORT}`);
  if (lan) console.log(`  On your network   →  http://${lan}:${PORT}  (open this on a phone/tablet)`);
  console.log('');
});
