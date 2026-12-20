// The client SyncEngine (src/sync/engine.ts) against a real server/index.js:
// the offline outbox (queue, coalescing, surviving a crash, draining on
// reconnect) and rollback of edits the server rejects for permissions.
//
// engine.ts is bundled in memory with esbuild (installed with vite). IndexedDB
// is replaced by an in-memory LocalDB kept on globalThis, so a "crashed" engine
// can be reopened over the same stored data, as a reloaded tab would be.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const PORT = 20000 + Math.floor(Math.random() * 20000);
const ROOT = path.resolve(import.meta.dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000, what = 'condition') {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const FAKE_IDB = `
const dbs = (globalThis.__fakeIdb ??= new Map());
export class LocalDB {
  constructor(name) { this.name = name; }
  async open() {
    if (!dbs.has(this.name)) dbs.set(this.name, { entries: new Map(), outbox: new Map(), meta: new Map() });
    this.s = dbs.get(this.name);
  }
  async all(store) { return [...this.s[store].values()].map((v) => structuredClone(v)); }
  async getMeta(key) { return this.s.meta.get(key); }
  put(store, value, key) { this.s[store].set(store === 'meta' ? key : value.key, structuredClone(value)); }
  del(store, key) { this.s[store].delete(key); }
  async flush() {}
  async clear() { for (const m of Object.values(this.s)) m.clear(); }
}`;

let server;
let dataDir;
let SyncEngine;
const engines = [];

before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'statesync-test-'));
  server = spawn(process.execPath, [path.join(ROOT, 'server/index.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir },
    stdio: 'ignore',
  });
  await until(() => fetch(`http://127.0.0.1:${PORT}/api/health`).then((r) => r.ok, () => false), 8000, 'server');

  const out = await build({
    entryPoints: [path.join(ROOT, 'src/sync/engine.ts')],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    define: { 'import.meta.env': JSON.stringify({ VITE_SYNC_URL: `ws://127.0.0.1:${PORT}/sync` }) },
    plugins: [
      {
        name: 'fake-idb',
        setup(b) {
          b.onResolve({ filter: /^\.\/idb$/ }, () => ({ path: 'idb', namespace: 'fake' }));
          b.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: FAKE_IDB, loader: 'js' }));
        },
      },
    ],
  });
  globalThis.window = new EventTarget(); // no BroadcastChannel: each engine acts as its own device
  globalThis.location = { protocol: 'http:', host: `127.0.0.1:${PORT}` };
  const code = out.outputFiles[0].text;
  ({ SyncEngine } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`));
});

after(async () => {
  for (const e of engines) e.destroy();
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let n = 0;
async function open(ws, user, dev = `dev${++n}`) {
  const e = new SyncEngine({ ws, user, dev, tab: `tab${n}`, deviceName: dev });
  engines.push(e);
  await e.init();
  return e;
}
const online = (e) => until(() => e.online, 8000, `${e.id.user} online`);

test('offline edits queue in the outbox, coalesce, survive a crash and drain on reconnect', async () => {
  const ws = `q${Date.now().toString(36)}`;
  const laptop = await open(ws, 'ann', 'laptop');
  await online(laptop);

  laptop.goOffline();
  for (let i = 1; i <= 100; i++) laptop.set('doc/w/a/title', `draft ${i}`); // 100 keystrokes
  laptop.set('doc/w/a/note', 'written offline');
  assert.equal(laptop.outbox.size, 2, '100 edits to one key + 1 other key = 2 queued ops');
  assert.ok(laptop.stats.coalesced >= 99, 'repeated edits are coalesced');

  // Crash while offline, then reopen the same device over the same local data.
  laptop.destroy();
  const reopened = await open(ws, 'ann', 'laptop');
  assert.equal(reopened.outbox.size, 2, 'queued changes survive the crash');
  assert.equal(reopened.get('doc/w/a/title'), 'draft 100');

  await online(reopened);
  await until(() => reopened.outbox.size === 0, 8000, 'outbox to drain');

  const tablet = await open(ws, 'ann', 'tablet');
  await online(tablet);
  await until(() => tablet.get('doc/w/a/title') === 'draft 100', 8000, 'tablet to receive the queued edits');
  assert.equal(tablet.get('doc/w/a/note'), 'written offline');
});

test('an edit the server rejects for permissions is rolled back with a reason', async () => {
  const ws = `p${Date.now().toString(36)}`;
  const ann = await open(ws, 'ann');
  await online(ann);
  ann.set('doc/w/a/title', 'Owner title');
  await until(() => ann.outbox.size === 0, 8000, 'owner edit to sync');

  const bob = await open(ws, 'bob');
  await online(bob);
  await until(() => bob.role === 'editor' && bob.get('doc/w/a/title') === 'Owner title', 8000, 'bob to join');

  ann.set('acl/bob', 'viewer');
  await until(() => bob.role === 'viewer', 8000, 'bob to become a viewer');

  const events = [];
  bob.on((e) => events.push(e));
  bob.goOffline();
  bob.set('doc/w/a/title', 'Viewer edit');
  assert.equal(bob.get('doc/w/a/title'), 'Viewer edit', 'the edit applies locally while offline');

  bob.goOnline();
  await until(() => events.some((e) => e.type === 'rejected'), 8000, 'rejection');
  const rejected = events.find((e) => e.type === 'rejected');
  assert.equal(rejected.count, 1);
  assert.match(rejected.reasons[0], /view-only/);
  assert.equal(bob.get('doc/w/a/title'), 'Owner title', 'rolled back to the server value');
  assert.equal(bob.outbox.size, 0);
  assert.equal(ann.get('doc/w/a/title'), 'Owner title', 'other devices never saw the rejected edit');
});

test('before any server grants a role the user works as local owner (SNH-02)', async () => {
  const e = new SyncEngine({ ws: 'never-connected', user: 'zoe', dev: 'd', tab: 't', deviceName: 'd' });
  assert.equal(e.role, 'owner');
  assert.equal(e.roleIsLocal, true);
});
