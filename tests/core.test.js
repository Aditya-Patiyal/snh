// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { HybridClock, compareHlc, decodeHlc } from '../shared/hlc.js';
import { mergeOp, materialize } from '../shared/lww.js';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'statesync-test-'));
const { Workspace } = await import('../server/store.js');

// ------------------------------------------------------------------ HLC

test('HLC never goes backwards, even if the wall clock does', () => {
  let wall = 10_000;
  const c = new HybridClock('a', () => wall);
  const seen = [];
  for (let i = 0; i < 50; i++) {
    if (i === 20) wall -= 5_000; // NTP correction / user changes clock
    if (i % 7 === 0) wall += 3;
    seen.push(c.tick());
  }
  for (let i = 1; i < seen.length; i++) assert.equal(compareHlc(seen[i], seen[i - 1]), 1, `${seen[i]} > ${seen[i - 1]}`);
});

test('HLC: after receiving a remote stamp, local stamps sort after it', () => {
  const slow = new HybridClock('slow', () => 1_000); // device with a clock 1 min behind
  const remote = new HybridClock('fast', () => 61_000).tick();
  slow.receive(remote);
  assert.equal(compareHlc(slow.tick(), remote), 1);
  assert.equal(decodeHlc(remote).node, 'fast');
});

// ------------------------------------------------------------------ LWW CRDT

function rng(seed) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test('LWW map converges for any delivery order, with duplicates', () => {
  const rand = rng(42);
  const nodes = ['laptop', 'tablet', 'phone'].map((n) => new HybridClock(n, () => Math.floor(rand() * 50)));
  const ops = [];
  for (let i = 0; i < 300; i++) {
    const n = nodes[Math.floor(rand() * nodes.length)];
    ops.push({ key: `doc/k${Math.floor(rand() * 12)}`, value: i, hlc: n.tick() });
  }
  const states = [];
  for (let run = 0; run < 25; run++) {
    const shuffled = [...ops, ...ops.slice(0, 60)].sort(() => rand() - 0.5); // reorder + duplicate
    const m = new Map();
    for (const op of shuffled) mergeOp(m, op);
    states.push(JSON.stringify([...m].sort()));
  }
  assert.equal(new Set(states).size, 1, 'all replicas identical');
});

test('materialize builds nested objects and skips tombstones', () => {
  const m = new Map();
  mergeOp(m, { key: 'doc/w/a/title', value: 'Revenue', hlc: '1' });
  mergeOp(m, { key: 'doc/w/a/size', value: 'm', hlc: '2' });
  mergeOp(m, { key: 'doc/w/b/title', value: null, hlc: '3' });
  assert.deepEqual(materialize(m, 'doc/'), { w: { a: { title: 'Revenue', size: 'm' } } });
});

// ------------------------------------------------------------------ server replica

const op = (clock, user, dev, key, value, base = null) => ({ key, value, hlc: clock.tick(), dev, user, base });

function fresh() {
  const ws = new Workspace(`t${Math.random().toString(36).slice(2)}`);
  ws.reset();
  return ws;
}

test('first user becomes owner, later users editors', () => {
  const ws = fresh();
  ws.admit('ann');
  ws.admit('bob');
  assert.equal(ws.roleOf('ann'), 'owner');
  assert.equal(ws.roleOf('bob'), 'editor');
});

test('permissions: viewers, other people’s sessions and ACL changes are rejected', () => {
  const ws = fresh();
  ws.admit('ann');
  ws.admit('bob');
  const c = new HybridClock('x');
  c.receive(ws.get('acl/bob').hlc); // a real client has seen the entry it is editing
  ws.applyBatch('ann', [op(c, 'ann', 'd1', 'acl/bob', 'viewer', ws.get('acl/bob').hlc)]);
  assert.equal(ws.roleOf('bob'), 'viewer');

  const r = ws.applyBatch('bob', [
    op(c, 'bob', 'd2', 'doc/w/a/title', 'hacked'),
    op(c, 'bob', 'd2', 'session/ann/dash', 'x'),
    op(c, 'bob', 'd2', 'acl/bob', 'owner'),
    op(c, 'bob', 'd2', 'session/bob/dash', 'ok'), // own session is always allowed
  ]);
  assert.equal(r.rejected.length, 3);
  assert.equal(r.accepted.length, 1);
  assert.equal(ws.get('doc/w/a/title'), undefined);
  assert.equal(ws.roleOf('bob'), 'viewer');
});

test('sequential edits (author saw the latest version) are not conflicts', () => {
  const ws = fresh();
  ws.admit('ann');
  const c = new HybridClock('x');
  const a = op(c, 'ann', 'laptop', 'doc/w/a/title', 'One');
  ws.applyBatch('ann', [a]);
  const r = ws.applyBatch('ann', [op(c, 'ann', 'tablet', 'doc/w/a/title', 'Two', a.hlc)]);
  assert.equal(r.serverOps.length, 0);
  assert.equal(ws.get('doc/w/a/title').value, 'Two');
});

test('concurrent offline edits are detected and both versions kept', () => {
  const ws = fresh();
  ws.admit('ann');
  const c = new HybridClock('x');
  const v0 = op(c, 'ann', 'laptop', 'doc/w/a/title', 'Revenue');
  ws.applyBatch('ann', [v0]);

  // Both devices edit while looking at v0. The tablet's edit is made first but
  // arrives last (it was offline).
  const tabletEdit = op(c, 'ann', 'tablet', 'doc/w/a/title', 'Revenue (tablet)', v0.hlc);
  const laptopEdit = op(c, 'ann', 'laptop', 'doc/w/a/title', 'Revenue (laptop)', v0.hlc);
  ws.applyBatch('ann', [laptopEdit]);
  const r = ws.applyBatch('ann', [tabletEdit]);

  assert.equal(ws.get('doc/w/a/title').value, 'Revenue (laptop)', 'later HLC wins');
  assert.equal(r.serverOps.length, 1, 'a conflict record was created');
  const conflict = r.serverOps[0].value;
  assert.equal(conflict.winner.value, 'Revenue (laptop)');
  assert.equal(conflict.loser.value, 'Revenue (tablet)', 'the losing edit is preserved, not discarded');
});

test('duplicate delivery is idempotent', () => {
  const ws = fresh();
  ws.admit('ann');
  const c = new HybridClock('x');
  const a = op(c, 'ann', 'd1', 'doc/w/a/title', 'X');
  ws.applyBatch('ann', [a]);
  const seq = ws.seq;
  const r = ws.applyBatch('ann', [a, a]);
  assert.equal(ws.seq, seq);
  assert.equal(r.accepted.length + r.serverOps.length + r.rejected.length, 0);
});

test('delta sync returns only what changed since a sequence number', () => {
  const ws = fresh();
  ws.admit('ann');
  const c = new HybridClock('x');
  ws.applyBatch('ann', [op(c, 'ann', 'd', 'doc/a', 1), op(c, 'ann', 'd', 'doc/b', 1)]);
  const mark = ws.seq;
  ws.applyBatch('ann', [op(c, 'ann', 'd', 'doc/b', 2), op(c, 'ann', 'd', 'doc/c', 1)]);
  assert.deepEqual(ws.since(mark).map((o) => o.key).sort(), ['doc/b', 'doc/c']);
});
