import { useEffect, useState, type FormEvent } from 'react';
import { SyncEngine } from './sync/engine';
import { SessionStore, summarize, type ResumeSummary } from './app/session';
import { AppProvider } from './app/store';
import { deviceId, guessDeviceName, loadIdentity, saveIdentity, tabId, type SavedIdentity } from './app/identity';
import { Shell } from './app/ui/Shell';
import { Icon } from './app/ui/icons';

export default function App() {
  const [ident, setIdent] = useState<SavedIdentity | null>(() => loadIdentity());
  if (!ident) {
    return (
      <Login
        onDone={(i) => {
          saveIdentity(i);
          setIdent(i);
        }}
      />
    );
  }
  return (
    <Workspace
      key={`${ident.ws}/${ident.user}`}
      ident={ident}
      onSignOut={() => {
        saveIdentity(null);
        setIdent(null);
      }}
    />
  );
}

interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'warn' | 'ok';
}

function Workspace({ ident, onSignOut }: { ident: SavedIdentity; onSignOut: () => void }) {
  const [ready, setReady] = useState<{ engine: SyncEngine; session: SessionStore; resume: ResumeSummary | null } | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = (text: string, tone: Toast['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  };

  useEffect(() => {
    let alive = true;
    const engine = new SyncEngine({ ws: ident.ws, user: ident.user, dev: deviceId(), tab: tabId, deviceName: ident.deviceName });
    const session = new SessionStore(engine);

    const off = engine.on((e) => {
      if (e.type === 'reset') void engine.wipeLocal().then(() => location.reload());
      if (e.type === 'rejected') toast(`${e.count} change(s) were rolled back: ${e.reasons.join(' ')}`, 'warn');
      if (e.type === 'conflict') toast('Two devices edited the same thing. Review it under Conflicts.', 'warn');
      if (e.type === 'synced' && e.pushed > 0) toast(`Back online — ${e.pushed} queued change(s) synced.`, 'ok');
    });

    (async () => {
      // 1. Local replica from IndexedDB — works with zero network.
      await engine.init();
      // 2. Give the server a moment to hand us anything newer from other devices.
      await engine.firstSync;
      if (!alive) return;
      // 3. Reconstruct the working context.
      let resume: ResumeSummary | null = null;
      if (session.hasRemote()) {
        const st = session.adopt();
        const sum = summarize(st, engine.view('doc/'), engine.role, engine.id.dev, session.remoteLastActive());
        if (sum.items.length > 2 || sum.warnings.length) resume = sum;
      }
      setReady({ engine, session, resume });
      // Handy for demos: poke at the engine from DevTools.
      (window as any).__statesync = { engine, session };
    })().catch((err) => {
      console.error(err);
      toast(`Could not open local storage: ${err?.message ?? err}`, 'warn');
    });

    return () => {
      alive = false;
      off();
      session.dispose();
      engine.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!ready) {
    return (
      <div className="boot">
        <span className="logo big" aria-hidden="true">
          <i />
          <i />
        </span>
        <p>Reconstructing your workspace…</p>
      </div>
    );
  }

  return (
    <AppProvider value={{ engine: ready.engine, session: ready.session, toast }}>
      <Shell initialResume={ready.resume} onSignOut={onSignOut} />
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            <Icon name={t.tone === 'warn' ? 'alert' : t.tone === 'ok' ? 'check' : 'sync'} />
            {t.text}
          </div>
        ))}
      </div>
    </AppProvider>
  );
}

function Login({ onDone }: { onDone: (i: SavedIdentity) => void }) {
  const [user, setUser] = useState('');
  const [ws, setWs] = useState('demo');
  const [deviceName, setDeviceName] = useState(guessDeviceName());
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!user.trim()) return;
    onDone({ user: user.trim(), ws: ws.trim() || 'demo', deviceName: deviceName.trim() || guessDeviceName() });
  };
  return (
    <div className="login">
      <div className="login-pitch">
        <span className="logo big" aria-hidden="true">
          <i />
          <i />
        </span>
        <h1>
          Websites that <em>resume themselves</em>.
        </h1>
        <p>
          Close the tab, lose Wi-Fi, crash the browser, switch to your tablet, or come back next week. StateSync reconstructs exactly where you were — the screen, the half-finished
          workflow, the unsaved edits, even the cursor.
        </p>
        <ul>
          <li>
            <Icon name="wifiOff" /> Offline-first: every change lands on the device first
          </li>
          <li>
            <Icon name="device" /> Your session follows you between devices
          </li>
          <li>
            <Icon name="merge" /> Conflicting edits are detected, never silently lost
          </li>
        </ul>
      </div>
      <form className="login-card" onSubmit={submit}>
        <h2>Sign in</h2>
        <label htmlFor="l-user">Your name</label>
        <input id="l-user" autoFocus value={user} onChange={(e) => setUser(e.target.value)} placeholder="e.g. Aditya" maxLength={40} required />
        <p className="muted small">Use the same name on every device — that’s how your session follows you.</p>
        <label htmlFor="l-ws">Workspace</label>
        <input id="l-ws" value={ws} onChange={(e) => setWs(e.target.value)} maxLength={40} />
        <label htmlFor="l-dev">This device</label>
        <input id="l-dev" value={deviceName} onChange={(e) => setDeviceName(e.target.value)} maxLength={60} />
        <button className="btn primary full" type="submit" disabled={!user.trim()}>
          Continue <Icon name="arrow" />
        </button>
      </form>
    </div>
  );
}
