# StateSync — websites that resume themselves

**SpectoV National Hackathon '26 · Web Development Track · SNH-WD-01**

**Live demo:** https://snh-lac.vercel.app

Close the tab, lose Wi-Fi, crash the browser, switch to your tablet, or come back next week. StateSync rebuilds exactly where you were: the screen, the half-finished workflow, the unsaved edits, the selection, the scratch calculation, and even the cursor inside the field you were typing in.

The demo app is a collaborative **dashboard designer**, the scenario from the problem statement: *"starts designing a dashboard on Laptop A → loses internet → opens Tablet B."*

The sync engine is **written from scratch**: no Yjs, Automerge, Firebase, Redux or UI kit. Runtime dependencies are `react`, `react-dom` and `ws`.

---

## Quick start

```bash
npm install
npm run build
npm start            # → http://localhost:3000 (it also prints a LAN address)
```

Open the LAN address on a phone or tablet on the same Wi-Fi and sign in with the **same name**. Join links work as well: `http://<ip>:3000/?user=Aditya&device=iPad`.

Development with hot reload: `npm run dev` → http://localhost:5173

**Hosting the client and the sync server separately.** A static host such as Vercel cannot run `server/index.js`. Deploy the server on a Node host (it listens on `$PORT`; set `DATA_DIR` for where workspaces are saved), then build the client with `VITE_SYNC_URL=wss://<your-server-host>/sync`. Without `VITE_SYNC_URL` the client connects to `/sync` on its own host, which is what `npm start` serves. If the server can't be reached, the app keeps working locally and says so. The live demo's server runs on Render at `snh-sync.onrender.com`; if you move it, update both `VITE_SYNC_URL` on Vercel and `connect-src` in `vercel.json`, or the browser will block the connection.

Tests:

```bash
npm test                       # unit: clock, CRDT convergence, permissions, conflicts,
                               #       client outbox (offline queue) and permission rollback
node tests/e2e-protocol.mjs    # e2e: two simulated devices against the running server
                               #      (server on another port? PORT=4000 or SYNC_URL=ws://host:4000/sync)
```

---

## 3-minute demo script

| # | Do this | What the judges see |
|---|---|---|
| 1 | Click a widget and change its title **without saving**. Open **Calculator** and type half a formula. | Orange "Unsaved" tag and save bar |
| 2 | **Simulate → Lose network.** Click **Add widget**, pick *Line chart*, press **Next**, type half a title. | Pill: `Offline · 4 queued`. Everything keeps working. |
| 3 | **Simulate → Crash & reopen this tab.** | *"Welcome back — you're right where you left off"* with a chip for each restored item. The wizard is open at step 2, the half-typed title is there, **the cursor is at the same character**, and the queued changes sync with a toast. |
| 4 | Open the site on a tablet or phone with the same name. | It resumes *"from MacBook · Chrome"* with the same wizard step, draft and calculation. |
| 5 | Finish the wizard on the tablet. | The laptop shows the widget live and offers *"Continue from iPad?"* (handoff). |
| 6 | Laptop: **Lose network**, rename *Orders* and save. Tablet: rename *Orders* too. Laptop: **Restore network**. | Both devices converge, and a **Conflicts** badge appears on both. The losing edit is kept with its device name, and one click restores it. |
| 7 | **Team** tab: make a second user a *Viewer* while they have offline edits queued. | Their edits are **rejected by the server** with a reason and rolled back. On return they're told their access changed. |
| 8 | Click **Publish**, then crash the tab at step 2 of 4. | *"Publishing stopped at step 2/4 — Resume from step 2."* The half-finished action resumes on any device. |
| 9 | Open **X-ray**. | Live sync log, outbox, the session JSON being reconstructed, the hybrid clock, and counts of merged and rejected changes. |

---

## How it maps to the problem statement

| Required state | Where it lives / how it's restored |
|---|---|
| UI position | `session/<user>/scroll` (per dashboard), open panel, **focused field + caret position** |
| Unsaved work | `session/<user>/drafts`: edits kept apart from saved data, shown as a live preview, with Save / Discard |
| Workflow stage | Dashboard stage (Draft → Review → Published) plus wizard step (`session/<user>/wizard`) |
| Selected components | `session/<user>/selection` (multi-select) |
| Temporary calculations | `session/<user>/calc`: half-typed formula and pinned results |
| Navigation state | `session/<user>/dash` plus presence ("iPad is on *Q3 Revenue*") |
| Permissions | `acl/<user>`, enforced by the server; changes are surfaced on resume |
| Partially completed actions | `session/<user>/pending`: multi-step publish resumes from the step it stopped at |

| Expected output | Implementation |
|---|---|
| State capture | Every change becomes a timestamped op and is written to IndexedDB immediately (crash-safe) |
| State synchronization | WebSocket delta sync ("everything since seq #N") with an outbox, retries, and merging of repeated edits |
| Conflict resolution | LWW-Map CRDT plus server-side detection of concurrent edits using each op's `base` version; nothing is silently lost |
| Cross-device recovery | Session follows the *person*: the app resumes on start and offers handoff when another device is newer |
| Offline/online transition | Offline-first; heartbeat detects dead Wi-Fi in about 5s; queue drains on reconnect; service worker caches the app shell |
| Restoration of unfinished workflows | Wizard step and form, drafts, and an interrupted publish all come back |

---

## Architecture

```
 Browser tab                                                   Server (node:http + ws)
 ┌────────────────────────────────────────────┐               ┌──────────────────────────────┐
 │ React UI ─ reads ─► SessionStore (context)  │               │ Workspace replica (LWW map)  │
 │    │                   │ debounced writes    │               │  • permission check per op   │
 │    └── edits ─► SyncEngine                  │  push / ack   │  • concurrent-edit detection │
 │                  ├ LWW map (memory)         │ ◄───────────► │  • seq numbers → delta sync  │
 │                  ├ HybridClock              │  ops / welcome│  • presence                  │
 │                  ├ IndexedDB entries+outbox │               │  • atomic JSON persistence   │
 │                  └ BroadcastChannel ─► other tabs (no network needed)                       │
 └────────────────────────────────────────────┘               └──────────────────────────────┘
```

**Key ideas**

1. **Everything is one flat LWW map** of path keys → `{value, hlc, dev, user, base}`. Saved data is under `doc/`, a person's working context under `session/<user>/`, and roles under `acl/`. One merge rule covers all of it.
2. **Hybrid Logical Clocks** (`shared/hlc.js`) give every change a timestamp that never goes backwards, respects causality across devices, and breaks ties by device id. As a result every replica orders changes identically, whatever order they arrive in. This is tested with 25 random shuffles plus duplicates.
3. **Conflicts are data.** Each op records the version its author saw (`base`). If the server gets an op whose base isn't current, the author never saw the value it overwrites. That's a real concurrent edit, so the server writes a `doc/conflicts/<id>` entry holding both versions. It syncs to every device like any other state.
4. **Handoff, not mirroring.** Each tab keeps its own working copy of the session and streams it up. A tab only *adopts* the synced copy when it starts or when you accept "Continue from iPad?". Two open screens never fight over scroll position.
5. **The outbox merges repeated edits.** Typing 100 characters while offline produces 1 op, not 100. X-ray shows the count.

### Files

```
shared/hlc.js        Hybrid logical clock (shared by browser and server)
shared/lww.js        LWW-Map CRDT merge + materialize
server/store.js      Authoritative replica: permissions, conflicts, delta sync, persistence
server/index.js      HTTP static host + WebSocket protocol + presence + heartbeat
src/sync/engine.ts   Client sync engine (IndexedDB, outbox, reconnect, tabs)
src/sync/idb.ts      Promise wrapper over IndexedDB with batched transactions
src/app/session.ts   The resume layer: capture, adopt, handoff, resume summary
src/app/calc.ts      Expression parser for the calculator (no eval)
src/app/ui/*         Dashboard canvas, wizard, panels, banners, X-ray
public/sw.js         Hand-written service worker (app shell offline)
tests/               Unit tests + two-device protocol e2e
```

## Limits (honest notes)

- Last-writer-wins works per *field*, so two people typing in the same text field at the same instant get one version (the other goes to Conflicts). Character-level merging, as in Google Docs, would need a sequence CRDT and is out of scope here.
- On an abrupt power loss, edits from the last ~250 ms (the debounce window) can be lost. Closing a tab, crashing the tab or switching apps flushes first.
- The service worker needs HTTPS or `localhost`. Over plain LAN HTTP the app still resumes from IndexedDB, but the shell itself isn't cached for fully offline cold starts.
- Identity is "type your name": the demo has no passwords. Production would put real auth in front of the same `user` field.

## License

[MIT](LICENSE) © 2026 Aditya Patiyal
