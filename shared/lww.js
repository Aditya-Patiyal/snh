// LWW-Map CRDT — written from scratch.
//
// The whole application state is a flat map of path keys to entries:
//   "doc/dash/d1/widgets/w7/title" -> { value, hlc, dev, user, base }
//
// Merge rule (identical on every replica): the entry with the larger HLC wins.
// Because the rule is commutative, associative and idempotent, replicas that
// have seen the same set of changes — in ANY order, any number of times —
// end up in exactly the same state. That is what lets a device work offline
// for days and still converge when it reconnects.
//
// `base` records which version of the key the author was looking at when it
// made the edit. If a change arrives whose base is not the current version,
// the author never saw the value it is overwriting → a genuine concurrent edit,
// which the server surfaces as a conflict instead of silently dropping it.

import { compareHlc } from './hlc.js';

export function newer(incoming, current) {
  if (!current) return true;
  return compareHlc(incoming.hlc, current.hlc) > 0;
}

export function sameValue(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Merge one op into a Map<key, entry>. Returns true if state changed.
 */
export function mergeOp(map, op) {
  const cur = map.get(op.key);
  if (!newer(op, cur)) return false;
  map.set(op.key, op);
  return true;
}

/**
 * Turn the flat map into a nested object for a given prefix.
 * "doc/dash/d1/title" under prefix "doc/" → { dash: { d1: { title } } }
 */
export function materialize(entries, prefix) {
  const root = {};
  for (const [key, e] of entries) {
    // null is the tombstone value: the key was deleted.
    if (!key.startsWith(prefix) || e.value === undefined || e.value === null) continue;
    const parts = key.slice(prefix.length).split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts[i];
      if (typeof node[p] !== 'object' || node[p] === null) node[p] = {};
      node = node[p];
    }
    node[parts[parts.length - 1]] = e.value;
  }
  return root;
}
