// End-to-end check against a RUNNING server (npm start), speaking the real
// wire protocol as two devices. Run: node tests/e2e-protocol.mjs
// The server is found at SYNC_URL if set, else ws://localhost:$PORT/sync
// (PORT defaults to 3000, the same default as server/index.js).
import WebSocket from 'ws';
import { HybridClock } from '../shared/hlc.js';

const URL = process.env.SYNC_URL || `ws://localhost:${process.env.PORT || 3000}/sync`;
const HTTP = new globalThis.URL(URL.replace(/^ws/, 'http')).origin;
const WS = `e2e${Date.now().toString(36)}`;
let failures = 0;
const check = (ok, msg) => {
  console.log(`${ok ? '  ✔' : '  ✖'} ${msg}`);
  if (!ok) failures++;
};

class Device {
  constructor(user, dev, deviceName) {
    Object.assign(this, { user, dev, deviceName });
    this.clock = new HybridClock(dev);
    this.entries = new Map();
    this.seq = 0;
    this.inbox = [];
  }
  connect() {
    return new Promise((resolve) => {
      this.sock = new WebSocket(URL);
      this.sock.on('open', () => this.sock.send(JSON.stringify({ t: 'hello', ws: WS, user: this.user, dev: this.dev, tab: 't1', deviceName: this.deviceName, since: this.seq })));
      this.sock.on('message', (raw) => {
        const m = JSON.parse(raw);
        this.inbox.push(m);
        if (m.ops) for (const op of m.ops) this.apply(op);
        if (m.seq) this.seq = Math.max(this.seq, m.seq);
        if (m.t === 'welcome') resolve();
      });
    });
  }
  apply(op) {
    this.clock.receive(op.hlc);
    const cur = this.entries.get(op.key);
    if (!cur || op.hlc > cur.hlc) this.entries.set(op.key, op);
  }
  edit(key, value) {
    const op = { key, value, hlc: this.clock.tick(), dev: this.dev, user: this.user, base: this.entries.get(key)?.hlc ?? null };
    this.entries.set(key, op);
    return op;
  }
  push(ops) {
    const id = Math.random().toString(36).slice(2);
    return new Promise((resolve) => {
      const onMsg = (raw) => {
        const m = JSON.parse(raw);
        if (m.t === 'ack' && m.id === id) {
          this.sock.off('message', onMsg);
          for (const r of m.rejected) r.entry ? this.entries.set(r.key, r.entry) : this.entries.delete(r.key);
          resolve(m);
        }
      };
      this.sock.on('message', onMsg);
      this.sock.send(JSON.stringify({ t: 'push', id, ops }));
    });
  }
  close() {
    this.sock.close();
    return new Promise((r) => setTimeout(r, 100));
  }
  val(key) {
    return this.entries.get(key)?.value;
  }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`\nStateSync protocol e2e — workspace "${WS}"\n`);

const laptop = new Device('aditya', 'dvlaptop', 'Mac · Chrome');
const tablet = new Device('aditya', 'dvtablet', 'iPad · Safari');
const guest = new Device('guest', 'dvguest', 'Windows PC · Edge');

console.log('1. Laptop signs in, creates a dashboard, starts a wizard');
await laptop.connect();
check(laptop.val('acl/aditya') === 'owner', 'first user is owner');
await laptop.push([
  laptop.edit('doc/w/w1/title', 'Revenue'),
  laptop.edit('doc/w/w1/dash', 'd1'),
  laptop.edit('session/aditya/dash', 'd1'),
  laptop.edit('session/aditya/wizard', { step: 2, form: { title: 'Failed tx (half-typ' } }),
  laptop.edit('session/aditya/drafts', { w1: { title: 'Revenue — Q3' } }),
  laptop.edit('session/aditya/lastActive', { dev: 'dvlaptop', tab: 't1', deviceName: 'Mac · Chrome', at: Date.now() }),
]);

console.log('2. Laptop loses network. Tablet opens the site for the first time');
await laptop.close();
await tablet.connect();
check(tablet.val('session/aditya/wizard')?.step === 2, 'tablet reconstructs wizard at step 3/4');
check(tablet.val('session/aditya/wizard')?.form.title === 'Failed tx (half-typ', 'tablet gets the half-typed text');
check(tablet.val('session/aditya/drafts')?.w1?.title === 'Revenue — Q3', 'tablet gets the unsaved draft');
check(tablet.val('session/aditya/lastActive')?.deviceName === 'Mac · Chrome', 'tablet knows which device it is resuming from');

console.log('3. Both edit the same title while the laptop is offline → conflict');
const offlineEdit = laptop.edit('doc/w/w1/title', 'Revenue (laptop, offline)');
await wait(5);
await tablet.push([tablet.edit('doc/w/w1/title', 'Revenue (tablet)')]);
await laptop.connect(); // delta sync on reconnect
check(laptop.val('doc/w/w1/title') === 'Revenue (tablet)', 'laptop pulls the tablet edit on reconnect (delta sync)');
const beforePush = tablet.inbox.length;
await laptop.push([offlineEdit]);
await wait(150);
const conflict = [...laptop.entries.values()].find((e) => e.key.startsWith('doc/conflicts/'));
check(!!conflict, 'server recorded a conflict instead of silently dropping the offline edit');
check(conflict?.value.loser.value === 'Revenue (laptop, offline)' && conflict?.value.loser.deviceName === 'Mac · Chrome', 'losing version + its device are preserved');
check(tablet.inbox.slice(beforePush).some((m) => m.ops?.some((o) => o.key.startsWith('doc/conflicts/'))), 'tablet is notified of the conflict live');
check(laptop.val('doc/w/w1/title') === tablet.val('doc/w/w1/title'), 'both devices converge on the same value');

console.log('4. Permissions: owner makes guest a viewer; guest’s queued edits are rolled back');
await guest.connect();
const queued = guest.edit('doc/w/w1/title', 'guest was here');
const aclHlc = laptop.entries.get('acl/guest')?.hlc;
await laptop.push([{ ...laptop.edit('acl/guest', 'viewer'), base: aclHlc }]);
await wait(100);
const ack = await guest.push([queued]);
check(ack.rejected.length === 1 && /view-only/i.test(ack.rejected[0].reason), 'server rejected the viewer’s edit with a reason');
check(guest.val('doc/w/w1/title') !== 'guest was here', 'guest’s local copy rolled back to the server value');

console.log('5. Duplicate delivery is harmless');
const dup = tablet.edit('doc/w/w1/size', 'l');
const a1 = await tablet.push([dup]);
const a2 = await tablet.push([dup, dup]);
check(a2.seq === a1.seq, 'replaying the same op does not change server state');

console.log('6. Presence');
const presence = [...tablet.inbox].reverse().find((m) => m.t === 'presence');
check(presence?.devices.filter((d) => d.online).length === 3, 'server reports 3 online devices');

await Promise.all([laptop.close(), tablet.close(), guest.close()]);
await fetch(`${HTTP}/api/reset?ws=${WS}`, { method: 'POST' });
console.log(failures ? `\n${failures} check(s) FAILED\n` : '\nAll checks passed\n');
process.exit(failures ? 1 : 0);
