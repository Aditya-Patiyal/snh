// Authoritative per-workspace replica, persisted to disk as JSON.
//
// The server is "just another replica" running the same LWW merge as browsers,
// plus three jobs browsers can't do on their own:
//   1. enforce permissions (a viewer's edits are rejected, never merged);
//   2. assign a monotonic sequence number so clients can ask "what changed
//      since #N?" and receive only the delta (delta-state sync);
//   3. detect concurrent edits and record them as shared conflict entries.

import fs from 'node:fs';
import path from 'node:path';
import { HybridClock } from '../shared/hlc.js';
import { newer, sameValue } from '../shared/lww.js';

const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const NON_CONFLICT_SUFFIXES = ['/order', '/updatedAt', '/updatedBy'];

export class Workspace {
  constructor(id) {
    this.id = id;
    this.file = path.join(DATA_DIR, `${id.replace(/[^a-z0-9_-]/gi, '_')}.json`);
    this.entries = new Map(); // key -> { op, seq }
    this.devices = {}; // dev -> { deviceName, user, lastSeen }
    this.seq = 0;
    this.clock = new HybridClock('server');
    this.seen = new Set(); // every op HLC this replica has processed
    this.saveTimer = null;
    this.load();
  }

  load() {
    if (!fs.existsSync(this.file)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.seq = raw.seq || 0;
      this.devices = raw.devices || {};
      for (const e of raw.entries || []) {
        this.entries.set(e.op.key, e);
        this.seen.add(e.op.hlc);
        this.clock.receive(e.op.hlc);
      }
    } catch (err) {
      console.error(`[store] could not read ${this.file}:`, err.message);
    }
  }

  save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const data = { seq: this.seq, devices: this.devices, entries: [...this.entries.values()] };
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, this.file); // atomic replace — a crash never leaves half a file
    }, 150);
  }

  reset() {
    clearTimeout(this.saveTimer);
    this.resetAt = Date.now();
    this.entries.clear();
    this.seen.clear();
    this.devices = {};
    this.seq = 0;
    if (fs.existsSync(this.file)) fs.unlinkSync(this.file);
  }

  get(key) {
    return this.entries.get(key)?.op;
  }

  roleOf(user) {
    return this.get(`acl/${user}`)?.value;
  }

  /** Server-authored change (role grants, conflict records). */
  write(key, value) {
    const op = { key, value, hlc: this.clock.tick(), dev: 'server', user: 'server', base: this.get(key)?.hlc ?? null };
    this.entries.set(key, { op, seq: ++this.seq });
    this.save();
    return op;
  }

  /** Ensure the user has a role. First user in a workspace becomes its owner. */
  admit(user) {
    if (this.roleOf(user)) return [];
    const hasOwner = [...this.entries.keys()].some((k) => k.startsWith('acl/') && this.get(k).value === 'owner');
    return [this.write(`acl/${user}`, hasOwner ? 'editor' : 'owner')];
  }

  canWrite(user, key) {
    const role = this.roleOf(user);
    if (key.startsWith(`session/${user}/`)) return { ok: true };
    if (key.startsWith('session/')) return { ok: false, reason: "You can't change another person's session." };
    if (key.startsWith('acl/')) {
      if (role !== 'owner') return { ok: false, reason: 'Only the workspace owner can change permissions.' };
      if (key === `acl/${user}`) return { ok: false, reason: "Owners can't change their own role." };
      return { ok: true };
    }
    if (key.startsWith('doc/')) {
      if (role === 'owner' || role === 'editor') return { ok: true };
      return { ok: false, reason: 'You have view-only access to this workspace.' };
    }
    return { ok: false, reason: 'Unknown key namespace.' };
  }

  /**
   * Apply a batch of client ops. Returns what to tell the sender and what to
   * broadcast to everyone else.
   */
  applyBatch(user, ops) {
    const accepted = []; // ops other replicas need
    const serverOps = []; // ops the server authored (everyone, sender included, needs these)
    const rejected = []; // { key, reason, entry }

    for (const op of ops) {
      if (!op || typeof op.key !== 'string' || typeof op.hlc !== 'string') continue;
      if (op.user !== user) {
        rejected.push({ key: op.key, reason: 'Identity mismatch.', entry: this.get(op.key) ?? null });
        continue;
      }
      const perm = this.canWrite(user, op.key);
      if (!perm.ok) {
        rejected.push({ key: op.key, reason: perm.reason, entry: this.get(op.key) ?? null });
        continue;
      }

      // Duplicate delivery (two tabs flushing the same shared outbox, a retry
      // after a dropped ack…) is a no-op — this is what makes pushes idempotent.
      if (this.seen.has(op.hlc)) continue;
      this.seen.add(op.hlc);
      this.clock.receive(op.hlc);
      const cur = this.get(op.key);

      const concurrent =
        cur &&
        op.key.startsWith('doc/') &&
        !op.key.startsWith('doc/conflicts/') &&
        !NON_CONFLICT_SUFFIXES.some((s) => op.key.endsWith(s)) &&
        op.base !== cur.hlc &&
        cur.dev !== op.dev &&
        cur.dev !== 'server' &&
        !sameValue(cur.value, op.value);

      const wins = newer(op, cur);
      if (wins) {
        this.entries.set(op.key, { op, seq: ++this.seq });
        accepted.push(op);
      }

      if (concurrent) {
        const winner = wins ? op : cur;
        const loser = wins ? cur : op;
        const describe = (o) => ({
          value: o.value,
          user: o.user,
          dev: o.dev,
          deviceName: this.devices[o.dev]?.deviceName || 'Unknown device',
          hlc: o.hlc,
        });
        const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        serverOps.push(
          this.write(`doc/conflicts/${id}`, {
            key: op.key,
            winner: describe(winner),
            loser: describe(loser),
            at: Date.now(),
            resolved: false,
          }),
        );
      }
    }
    if (accepted.length) this.save();
    return { accepted, serverOps, rejected };
  }

  /** Delta since a client's last seen sequence number. */
  since(seq) {
    const out = [];
    for (const { op, seq: s } of this.entries.values()) if (s > seq) out.push(op);
    return out;
  }

  touchDevice(dev, info) {
    // Sockets closing right after a reset shouldn't resurrect the workspace file.
    if (!this.entries.size && Date.now() - (this.resetAt ?? 0) < 2000) return;
    this.devices[dev] = { ...this.devices[dev], ...info, lastSeen: Date.now() };
    this.save();
  }
}

const workspaces = new Map();
export function getWorkspace(id) {
  if (!workspaces.has(id)) workspaces.set(id, new Workspace(id));
  return workspaces.get(id);
}
