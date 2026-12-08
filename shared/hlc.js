// Hybrid Logical Clock — written from scratch.
//
// Every change in StateSync is stamped with an HLC timestamp. HLCs combine the
// wall clock with a logical counter, so:
//   * timestamps always move forward on a device, even if its clock jumps back;
//   * after seeing a remote timestamp, every later local stamp sorts after it
//     (causality is preserved across devices);
//   * ties are broken by device id, so every replica orders every pair of
//     changes identically — which is what makes the merge deterministic.
//
// Encoded as a fixed-width string so plain string comparison === causal order:
//   "<15-digit ms>:<5-digit counter>:<device id>"

const pad = (n, w) => String(n).padStart(w, '0');

export function encodeHlc(ms, counter, node) {
  return `${pad(ms, 15)}:${pad(counter, 5)}:${node}`;
}

export function decodeHlc(s) {
  const [ms, counter, ...rest] = s.split(':');
  return { ms: Number(ms), counter: Number(counter), node: rest.join(':') };
}

export function compareHlc(a, b) {
  if (a === b) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  return a < b ? -1 : 1;
}

export class HybridClock {
  constructor(node, now = () => Date.now()) {
    this.node = node;
    this.now = now;
    this.ms = 0;
    this.counter = 0;
  }

  /** Stamp a local event. */
  tick() {
    const wall = this.now();
    if (wall > this.ms) {
      this.ms = wall;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
    return encodeHlc(this.ms, this.counter, this.node);
  }

  /** Fold in a timestamp received from another replica. */
  receive(remote) {
    if (!remote) return;
    const r = decodeHlc(remote);
    const wall = this.now();
    if (wall > this.ms && wall > r.ms) {
      this.ms = wall;
      this.counter = 0;
    } else if (r.ms > this.ms) {
      this.ms = r.ms;
      this.counter = r.counter + 1;
    } else if (r.ms === this.ms) {
      this.counter = Math.max(this.counter, r.counter) + 1;
    } else {
      this.counter += 1;
    }
  }
}
