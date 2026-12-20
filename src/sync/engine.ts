// SyncEngine — the client half of StateSync, written from scratch.
//
//   local edit ─► LWW map (memory) ─► IndexedDB (entries + outbox)  ← survives crash/close
//                     │                     │
//                     │                     └─► BroadcastChannel  ← other tabs, even offline
//                     └─► outbox ─► WebSocket push ─► server ─► ack / reject / conflict
//
// Offline is the normal case, not an error: every edit lands locally first and
// the outbox drains whenever a connection exists. Repeated edits to the same
// key while unsynced are coalesced into one op (100 keystrokes → 1 op).

import { HybridClock } from '../../shared/hlc.js';
import { newer, sameValue, materialize } from '../../shared/lww.js';
import { LocalDB } from './idb';
import type { DeviceInfo, Identity, LogEvent, NetStatus, Op } from './types';

export type EngineEvent =
  | { type: 'rejected'; count: number; reasons: string[] }
  | { type: 'conflict'; id: string }
  | { type: 'reset' }
  | { type: 'synced'; pulled: number; pushed: number };

const PING_EVERY = 5000;

/**
 * Where the sync server lives. Set VITE_SYNC_URL (e.g. wss://sync.example.com/sync)
 * when the client is hosted separately from server/index.js (static hosts such as
 * Vercel cannot run the WebSocket server). Unset, it falls back to /sync on the
 * page's own host, which is what `npm start` and the Vite dev proxy serve.
 */
export function syncUrl(): string {
  const configured = (import.meta.env.VITE_SYNC_URL as string | undefined)?.trim();
  if (configured) return configured;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/sync`;
}

/** HTTP base of the sync server (for /api/*), derived from syncUrl(). Empty = same origin. */
export function syncApiBase(): string {
  const configured = (import.meta.env.VITE_SYNC_URL as string | undefined)?.trim();
  if (!configured) return '';
  const u = new URL(configured);
  u.protocol = u.protocol === 'wss:' ? 'https:' : 'http:';
  return u.origin;
}
const PONG_TIMEOUT = 4000;

export class SyncEngine {
  entries = new Map<string, Op>();
  outbox = new Map<string, Op>();
  status: NetStatus = 'connecting';
  simulatedOffline = false;
  devices: DeviceInfo[] = [];
  log: LogEvent[] = [];
  stats = { localOps: 0, coalesced: 0, pushed: 0, pulled: 0, conflicts: 0, rejected: 0, tabOps: 0 };
  lastSeq = 0;
  lastSyncAt = 0;
  version = 0;
  loadedFromDisk = 0;

  readonly clock: HybridClock;
  private db: LocalDB;
  private sock: WebSocket | null = null;
  private inflight = new Map<string, Op[]>();
  private inflightHlc = new Set<string>();
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pongDeadline: ReturnType<typeof setTimeout> | undefined;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private bc: BroadcastChannel | null = null;
  private listeners = new Set<() => void>();
  private eventListeners = new Set<(e: EngineEvent) => void>();
  private notifyQueued = false;
  private memo = new Map<string, { v: number; val: any }>();
  private logId = 0;
  private route = '';
  private firstSyncResolve!: () => void;
  readonly firstSync: Promise<void>;

  constructor(readonly id: Identity) {
    this.clock = new HybridClock(`${id.dev}.${id.tab}`);
    this.db = new LocalDB(`statesync:${id.ws}`);
    this.firstSync = new Promise((r) => (this.firstSyncResolve = r));
  }

  // ---------------------------------------------------------------- lifecycle

  private destroyed = false;

  async init() {
    await this.db.open();
    if (this.destroyed) return;
    const [entries, outbox, seq] = await Promise.all([
      this.db.all<Op>('entries'),
      this.db.all<Op>('outbox'),
      this.db.getMeta<number>('lastSeq'),
    ]);
    for (const op of entries) {
      this.entries.set(op.key, op);
      this.clock.receive(op.hlc);
    }
    if (this.destroyed) return;
    for (const op of outbox) this.outbox.set(op.key, op);
    this.lastSeq = seq ?? 0;
    this.loadedFromDisk = entries.length;
    this.push('restore', `Loaded ${entries.length} keys from IndexedDB, ${outbox.length} unsynced change(s) in outbox`);

    if ('BroadcastChannel' in window) {
      this.bc = new BroadcastChannel(`statesync:${this.id.ws}`);
      this.bc.onmessage = (e) => this.onTabMessage(e.data);
    }
    window.addEventListener('online', this.onBrowserOnline);
    window.addEventListener('offline', this.onBrowserOffline);
    window.addEventListener('pagehide', this.onPageHide);
    this.connect();
    // Don't block the UI forever if we're offline: resume from disk after a beat.
    setTimeout(() => this.firstSyncResolve(), 1500);
    this.mark();
  }

  destroy() {
    this.destroyed = true;
    window.removeEventListener('online', this.onBrowserOnline);
    window.removeEventListener('offline', this.onBrowserOffline);
    window.removeEventListener('pagehide', this.onPageHide);
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    clearTimeout(this.pongDeadline);
    this.bc?.close();
    const s = this.sock;
    this.sock = null;
    s?.close();
  }

  private onBrowserOnline = () => {
    this.push('net', 'Browser reports network is back');
    if (!this.sock && !this.simulatedOffline) this.connect();
  };
  private onBrowserOffline = () => {
    this.push('net', 'Browser reports network lost');
    this.sock?.close();
  };
  private onPageHide = () => {
    void this.db.flush();
  };

  // ---------------------------------------------------------------- reading

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;

  on(fn: (e: EngineEvent) => void) {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  get<T = unknown>(key: string): T | undefined {
    const v = this.entries.get(key)?.value;
    return (v === null ? undefined : v) as T | undefined;
  }

  entry(key: string) {
    return this.entries.get(key);
  }

  /** Nested object view of every key under a prefix (memoised per version). */
  view<T = any>(prefix: string): T {
    const m = this.memo.get(prefix);
    if (m && m.v === this.version) return m.val;
    const val = materialize(this.entries, prefix);
    this.memo.set(prefix, { v: this.version, val });
    return val as T;
  }

  /**
   * The user's role. Roles are granted by the server; until one has been (first
   * visit, sync server unreachable) the user works as owner of their local copy.
   * This is only a UI decision: the server re-checks every queued op when it
   * connects and rejects (and the client rolls back) anything the real role forbids.
   */
  get role(): 'owner' | 'editor' | 'viewer' {
    return this.get(`acl/${this.id.user}`) ?? 'owner';
  }

  /** True while the role above is the local default, not one a server granted. */
  get roleIsLocal(): boolean {
    return this.get(`acl/${this.id.user}`) === undefined;
  }

  // ---------------------------------------------------------------- writing

  set(key: string, value: unknown) {
    this.setMany({ [key]: value });
  }

  setMany(changes: Record<string, unknown>) {
    const ops: Op[] = [];
    for (const [key, value] of Object.entries(changes)) {
      const prev = this.entries.get(key);
      if (prev && sameValue(prev.value, value)) continue;
      const pending = this.outbox.get(key);
      const op: Op = {
        key,
        value,
        hlc: this.clock.tick(),
        dev: this.id.dev,
        user: this.id.user,
        base: pending ? pending.base : (prev?.hlc ?? null),
      };
      if (pending && !this.inflightHlc.has(pending.hlc)) this.stats.coalesced++;
      this.entries.set(key, op);
      this.outbox.set(key, op);
      this.db.put('entries', op);
      this.db.put('outbox', op);
      ops.push(op);
    }
    if (!ops.length) return;
    this.stats.localOps += ops.length;
    this.bc?.postMessage({ t: 'ops', ops, tab: this.id.tab });
    const first = ops[0].key;
    if (!first.startsWith(`session/`) || ops.length > 1)
      this.push('local', ops.length === 1 ? `Edited ${first}` : `Edited ${ops.length} keys`, first);
    this.scheduleFlush();
    this.mark();
  }

  // ---------------------------------------------------------------- network

  get online() {
    return this.status === 'online';
  }

  goOffline() {
    this.simulatedOffline = true;
    this.push('net', 'Simulated network loss — working offline');
    const s = this.sock;
    this.sock = null;
    s?.close();
    this.setStatus('offline');
  }

  goOnline() {
    this.simulatedOffline = false;
    this.push('net', 'Simulated network restored');
    this.retry = 0;
    this.connect();
  }

  where(route: string) {
    this.route = route;
    this.send({ t: 'where', route });
  }

  private connect() {
    if (this.destroyed || this.simulatedOffline || this.sock) return;
    clearTimeout(this.retryTimer);
    this.setStatus('connecting');
    const sock = new WebSocket(syncUrl());
    this.sock = sock;
    sock.onopen = () => {
      if (this.sock !== sock) return;
      const { ws, user, dev, tab, deviceName } = this.id;
      sock.send(JSON.stringify({ t: 'hello', ws, user, dev, tab, deviceName, since: this.lastSeq }));
    };
    sock.onmessage = (e) => {
      if (this.sock !== sock) return;
      try {
        this.onMessage(JSON.parse(e.data));
      } catch (err) {
        console.error('[sync] bad message', err);
      }
    };
    sock.onclose = () => {
      if (this.sock !== sock) return;
      this.sock = null;
      this.inflight.clear();
      this.inflightHlc.clear();
      clearInterval(this.pingTimer);
      clearTimeout(this.pongDeadline);
      if (this.status === 'online') this.push('net', 'Connection lost — changes will queue locally');
      this.setStatus('offline');
      this.scheduleReconnect();
    };
    sock.onerror = () => sock.close();
  }

  private scheduleReconnect() {
    if (this.simulatedOffline) return;
    const delay = Math.min(8000, 400 * 2 ** this.retry) + Math.random() * 300;
    this.retry = Math.min(this.retry + 1, 6);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  private send(msg: unknown) {
    if (this.sock && this.sock.readyState === WebSocket.OPEN && this.status === 'online') this.sock.send(JSON.stringify(msg));
  }

  private setStatus(s: NetStatus) {
    if (this.status === s) return;
    this.status = s;
    this.mark();
  }

  private startHeartbeat() {
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      if (!this.sock) return;
      this.send({ t: 'ping' });
      clearTimeout(this.pongDeadline);
      // A silently dead network (Wi-Fi pulled) never fires `close`; detect it ourselves.
      this.pongDeadline = setTimeout(() => this.sock?.close(), PONG_TIMEOUT);
    }, PING_EVERY);
  }

  private onMessage(msg: any) {
    switch (msg.t) {
      case 'welcome': {
        if (msg.seq < this.lastSeq) {
          // Server lost its data (demo reset). Start clean.
          this.emit({ type: 'reset' });
          return;
        }
        this.retry = 0;
        const since = this.lastSeq;
        const pulled = this.applyRemote(msg.ops, 'server');
        this.bumpSeq(msg.seq);
        this.setStatus('online');
        this.startHeartbeat();
        this.push('net', `Connected — pulled ${msg.ops.length} change(s) since seq #${since}`);
        if (this.route) this.send({ t: 'where', route: this.route });
        void this.reloadOutbox().then(() => {
          const pushed = this.flush();
          this.emit({ type: 'synced', pulled, pushed });
        });
        this.firstSyncResolve();
        break;
      }
      case 'ops':
        this.applyRemote(msg.ops, 'server');
        this.bumpSeq(msg.seq);
        break;
      case 'ack':
        this.onAck(msg);
        break;
      case 'presence':
        this.devices = msg.devices;
        this.mark();
        break;
      case 'pong':
        clearTimeout(this.pongDeadline);
        break;
      case 'reset':
        this.emit({ type: 'reset' });
        break;
    }
  }

  private bumpSeq(seq: number) {
    if (seq > this.lastSeq) {
      this.lastSeq = seq;
      this.db.put('meta', seq, 'lastSeq');
    }
    this.lastSyncAt = Date.now();
  }

  /** Another tab may have queued ops in the shared IndexedDB outbox. */
  private async reloadOutbox() {
    const stored = await this.db.all<Op>('outbox');
    for (const op of stored) {
      const mine = this.outbox.get(op.key);
      if (!mine || newer(op, mine)) this.outbox.set(op.key, op);
    }
  }

  private scheduleFlush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flush(), 60);
  }

  /** Push every unsynced op that isn't already in flight. Returns count sent. */
  flush(): number {
    if (!this.online) return 0;
    const ops = [...this.outbox.values()].filter((op) => op.user === this.id.user && !this.inflightHlc.has(op.hlc));
    if (!ops.length) return 0;
    for (let i = 0; i < ops.length; i += 400) {
      const chunk = ops.slice(i, i + 400);
      const id = Math.random().toString(36).slice(2);
      this.inflight.set(id, chunk);
      for (const op of chunk) this.inflightHlc.add(op.hlc);
      this.send({ t: 'push', id, ops: chunk });
    }
    this.stats.pushed += ops.length;
    this.mark();
    return ops.length;
  }

  private onAck(msg: { id: string; seq: number; rejected: { key: string; reason: string; entry: Op | null }[] }) {
    const ops = this.inflight.get(msg.id) ?? [];
    this.inflight.delete(msg.id);
    for (const op of ops) {
      this.inflightHlc.delete(op.hlc);
      if (this.outbox.get(op.key)?.hlc === op.hlc) {
        this.outbox.delete(op.key);
        this.db.del('outbox', op.key);
      }
    }
    if (msg.rejected?.length) {
      // The server is authoritative on permissions: roll the rejected keys back.
      for (const r of msg.rejected) {
        if (r.entry) {
          this.entries.set(r.key, r.entry);
          this.db.put('entries', r.entry);
        } else {
          this.entries.delete(r.key);
          this.db.del('entries', r.key);
        }
      }
      this.stats.rejected += msg.rejected.length;
      const reasons = [...new Set(msg.rejected.map((r) => r.reason))];
      this.push('reject', `Server rejected ${msg.rejected.length} change(s): ${reasons.join(' ')}`);
      this.emit({ type: 'rejected', count: msg.rejected.length, reasons });
    }
    const confirmed = ops.length - (msg.rejected?.length ?? 0);
    if (confirmed > 0) this.push('ack', `Server confirmed ${confirmed} change(s) · seq #${msg.seq}`);
    this.bumpSeq(msg.seq);
    if (this.outbox.size) this.scheduleFlush();
    this.mark();
  }

  private applyRemote(ops: Op[], source: 'server' | 'tab'): number {
    let changed = 0;
    for (const op of ops) {
      this.clock.receive(op.hlc);
      if (!newer(op, this.entries.get(op.key))) continue;
      this.entries.set(op.key, op);
      if (source === 'server') this.db.put('entries', op);
      changed++;
      if (op.key.startsWith('doc/conflicts/') && op.value && !(op.value as any).resolved) {
        this.stats.conflicts++;
        this.push('conflict', `Concurrent edit detected on ${(op.value as any).key}`, (op.value as any).key);
        this.emit({ type: 'conflict', id: op.key.split('/')[2] });
      }
    }
    if (changed) {
      if (source === 'server') {
        this.stats.pulled += changed;
        const shown = ops.filter((o) => !o.key.startsWith('session/') || o.user !== this.id.user);
        if (shown.length) this.push('remote', `Received ${changed} change(s) from ${source}`, shown[0]?.key);
      }
      this.mark();
    }
    return changed;
  }

  private onTabMessage(msg: any) {
    if (msg?.t !== 'ops' || msg.tab === this.id.tab) return;
    this.stats.tabOps += msg.ops.length;
    const n = this.applyRemote(msg.ops, 'tab');
    if (n) this.push('tab', `Another tab changed ${n} key(s) — synced locally, no network needed`, msg.ops[0]?.key);
  }

  async wipeLocal() {
    await this.db.clear();
  }

  // ---------------------------------------------------------------- plumbing

  private push(kind: LogEvent['kind'], text: string, key?: string) {
    this.log.push({ id: ++this.logId, at: Date.now(), kind, text, key });
    if (this.log.length > 250) this.log.splice(0, this.log.length - 250);
    this.mark();
  }

  private emit(e: EngineEvent) {
    for (const fn of this.eventListeners) fn(e);
  }

  private mark() {
    this.version++;
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    queueMicrotask(() => {
      this.notifyQueued = false;
      for (const fn of this.listeners) fn();
    });
  }
}
