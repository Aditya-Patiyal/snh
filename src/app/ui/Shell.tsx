import { useEffect, useRef, useState } from 'react';
import { useApp, useCanEdit, useEngine, useSession } from '../store';
import { createDashboard, dashboards, seedDemo } from '../model';
import type { ResumeSummary } from '../session';
import { Canvas } from './Canvas';
import { DeviceList, RightPanel } from './Panels';
import { Wizard } from './Wizard';
import { HandoffBanner, ResumeBanner } from './Banners';
import { XRay } from './XRay';
import { Icon } from './icons';
import { PublishProvider } from './publish';
import { syncApiBase } from '../../sync/engine';

export function Shell({ initialResume, onSignOut }: { initialResume: ResumeSummary | null; onSignOut: () => void }) {
  const engine = useEngine();
  const { session } = useApp();
  const [s] = useSession();
  const doc = engine.view('doc/');
  const dashes = dashboards(doc);
  const [resume, setResume] = useState(initialResume);
  const [xray, setXray] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const seeded = useRef(false);

  // Brand-new workspace: the owner seeds demo content once they're connected.
  useEffect(() => {
    if (seeded.current || !engine.online || engine.role !== 'owner' || dashes.length) return;
    if (Object.keys(doc.dash ?? {}).length) return; // has (deleted) dashboards → not brand-new
    seeded.current = true;
    const id = seedDemo(engine);
    session.update({ dash: id });
  });

  // Keep the session pointing at a dashboard that exists.
  useEffect(() => {
    if (!dashes.length) return;
    if (!s.dash || !dashes.some((d) => d.id === s.dash)) session.update({ dash: dashes[0].id, selection: [] });
  }, [dashes.map((d) => d.id).join(), s.dash, session]);

  // Tell other devices what we're looking at (presence).
  useEffect(() => engine.where(s.dash ?? ''), [s.dash, engine, engine.status]);

  // Restore keyboard focus + caret after a resume / handoff.
  useEffect(() => {
    const f = session.state.focus;
    if (!f) return;
    const id = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = document.getElementById(f.id) as HTMLInputElement | HTMLTextAreaElement | null;
        if (!el) return;
        el.focus({ preventScroll: false });
        if (f.start !== null) {
          try {
            el.setSelectionRange(f.start, f.end ?? f.start);
          } catch {
            /* not a text field */
          }
        }
      }),
    );
    return () => cancelAnimationFrame(id);
  }, [session.restoreToken, session]);

  // Track the caret in tracked fields (arrow keys, clicks, selections, typing).
  useEffect(() => {
    let last = '';
    const onSel = () => {
      const el = document.activeElement as HTMLInputElement | null;
      if (!el || !el.hasAttribute?.('data-track') || el.selectionStart === null) return;
      const sig = `${el.id}:${el.selectionStart}:${el.selectionEnd}`;
      if (sig === last) return;
      last = sig;
      session.update({ focus: { id: el.id, start: el.selectionStart, end: el.selectionEnd } });
    };
    document.addEventListener('selectionchange', onSel, true);
    return () => document.removeEventListener('selectionchange', onSel, true);
  }, [session]);

  // On narrow screens, open the inspector when something gets selected.
  const selKey = s.selection.join();
  useEffect(() => {
    if (selKey && window.matchMedia('(max-width: 1100px)').matches) setPanelOpen(true);
  }, [selKey]);

  const current = dashes.find((d) => d.id === s.dash);

  return (
    <PublishProvider>
      <div className={`app ${sideOpen ? 'side-open' : ''} ${panelOpen ? 'panel-open' : ''}`}>
        <Header onMenu={() => setSideOpen(!sideOpen)} onXray={() => setXray(!xray)} xray={xray} onPanel={() => setPanelOpen(!panelOpen)} />
        <Sidebar onNavigate={() => setSideOpen(false)} onSignOut={onSignOut} />
        <main className="main">
          <div className="banners">
            {resume && (
              <ResumeBanner
                summary={resume}
                onDismiss={() => setResume(null)}
                onFresh={() => {
                  session.reset();
                  setResume(null);
                }}
              />
            )}
            <HandoffBanner />
            {engine.status === 'offline' && (
              <div className="offline-strip">
                <Icon name="wifiOff" /> {navigator.onLine ? 'Can’t reach the sync server.' : 'You’re offline.'} Keep working —{' '}
                {engine.outbox.size ? `${engine.outbox.size} change(s) are` : 'changes will be'} saved on this device and sync when the
                connection returns.
              </div>
            )}
          </div>
          {current || !dashes.length ? <Canvas /> : null}
        </main>
        <RightPanel onClose={() => setPanelOpen(false)} />
        {(sideOpen || panelOpen) && <div className="scrim" onClick={() => (setSideOpen(false), setPanelOpen(false))} />}
      </div>
      {s.wizard && <Wizard />}
      {xray && <XRay onClose={() => setXray(false)} />}
    </PublishProvider>
  );
}

function Header({ onMenu, onXray, xray, onPanel }: { onMenu: () => void; onXray: () => void; xray: boolean; onPanel: () => void }) {
  const engine = useEngine();
  const [menu, setMenu] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const pending = engine.outbox.size;

  let pill: { cls: string; icon: string; text: string; short: string };
  if (engine.status === 'offline') pill = { cls: 'off', icon: 'wifiOff', text: pending ? `Offline · ${pending} queued` : 'Offline', short: pending ? `${pending} queued` : 'Offline' };
  else if (engine.status === 'connecting') pill = { cls: 'wait', icon: 'sync', text: 'Connecting…', short: '…' };
  else if (pending) pill = { cls: 'wait', icon: 'sync', text: `Syncing ${pending}`, short: `${pending}` };
  else pill = { cls: 'on', icon: 'check', text: 'All changes synced', short: 'Synced' };

  const reset = async () => {
    if (!confirmReset) return setConfirmReset(true);
    await fetch(`${syncApiBase()}/api/reset?ws=${encodeURIComponent(engine.id.ws)}`, { method: 'POST' }).catch(() => {});
    await engine.wipeLocal();
    location.reload();
  };

  return (
    <header className="top">
      <button className="icon-btn only-narrow" onClick={onMenu} aria-label="Menu">
        <Icon name="menu" />
      </button>
      <div className="brand">
        <span className="logo" aria-hidden="true">
          <i />
          <i />
        </span>
        <b>StateSync</b>
        <span className="ws">{engine.id.ws}</span>
      </div>
      <div className="spacer" />
      <span className={`pill ${pill.cls}`} role="status" title={`Server sequence #${engine.lastSeq}`}>
        <Icon name={pill.icon} size={14} />
        <span className="pill-text">{pill.text}</span>
        <span className="pill-short">{pill.short}</span>
      </span>
      <div className="menu-wrap">
        <button className="btn ghost small" onClick={() => (setMenu(!menu), setConfirmReset(false))} aria-expanded={menu}>
          <Icon name="bolt" /> <span className="hide-sm">Simulate</span> <Icon name="chev" size={12} />
        </button>
        {menu && (
          <div className="menu" role="menu" onMouseLeave={() => setMenu(false)}>
            {engine.simulatedOffline ? (
              <button role="menuitem" onClick={() => (engine.goOnline(), setMenu(false))}>
                <Icon name="wifi" /> Restore network
              </button>
            ) : (
              <button role="menuitem" onClick={() => (engine.goOffline(), setMenu(false))}>
                <Icon name="wifiOff" /> Lose network
              </button>
            )}
            <button role="menuitem" onClick={() => location.reload()}>
              <Icon name="alert" /> Crash &amp; reopen this tab
            </button>
            <button role="menuitem" onClick={() => window.open(location.href, '_blank')}>
              <Icon name="layers" /> Open in a new tab
            </button>
            <hr />
            <button role="menuitem" className="danger" onClick={reset}>
              <Icon name="trash" /> {confirmReset ? 'Click again — wipes everyone’s data' : 'Reset demo workspace'}
            </button>
          </div>
        )}
      </div>
      <button className={`btn ghost small ${xray ? 'on' : ''}`} onClick={onXray} aria-pressed={xray}>
        <Icon name="eye" /> <span className="hide-sm">X-ray</span>
      </button>
      <button className="icon-btn only-narrow" onClick={onPanel} aria-label="Inspector">
        <Icon name="sliders" />
      </button>
      <span className="me" title={`${engine.id.user} · ${engine.id.deviceName}`}>
        <span className="avatar online">{engine.id.user.slice(0, 1).toUpperCase()}</span>
        <span className="hide-sm">
          {engine.id.user}
          <span className={`tag role-${engine.role}`} title={engine.roleIsLocal ? 'Local role until the sync server confirms it' : undefined}>
            {engine.role}
            {engine.roleIsLocal ? ' (local)' : ''}
          </span>
        </span>
      </span>
    </header>
  );
}

function Sidebar({ onNavigate, onSignOut }: { onNavigate: () => void; onSignOut: () => void }) {
  const engine = useEngine();
  const [s, session] = useSession();
  const canEdit = useCanEdit();
  const dashes = dashboards(engine.view('doc/'));

  return (
    <nav className="side" aria-label="Dashboards">
      <div className="side-section">
        <h4>Dashboards</h4>
        <ul className="dash-list">
          {dashes.map((d) => (
            <li key={d.id}>
              <button
                className={d.id === s.dash ? 'on' : ''}
                onClick={() => {
                  session.update({ dash: d.id, selection: [] });
                  onNavigate();
                }}
              >
                <span className="truncate">{d.title}</span>
                <span className={`stage stage-${d.stage ?? 'draft'}`}>{d.stage === 'review' ? 'review' : d.stage === 'published' ? 'live' : 'draft'}</span>
              </button>
            </li>
          ))}
        </ul>
        {canEdit && (
          <button
            className="btn ghost small full"
            onClick={() => {
              const id = createDashboard(engine, 'Untitled dashboard');
              session.update({ dash: id, selection: [] });
              onNavigate();
            }}
          >
            <Icon name="plus" /> New dashboard
          </button>
        )}
      </div>

      <div className="side-section">
        <h4>Your devices</h4>
        <DeviceList />
      </div>

      <details className="side-section guide">
        <summary>How to demo</summary>
        <ol>
          <li>Start adding a widget and stop at step 2 with a half-typed title.</li>
          <li>
            <b>Simulate → Lose network</b>, edit a widget and save it.
          </li>
          <li>
            <b>Simulate → Crash &amp; reopen.</b> Everything comes back, including your cursor.
          </li>
          <li>Open this site on a phone or tablet with the same name — tap <b>Continue here</b>.</li>
          <li>Edit the same title on two devices while one is offline, then reconnect → Conflicts.</li>
        </ol>
      </details>

      <div className="side-foot">
        <span className="muted small truncate">
          {engine.id.deviceName}
        </span>
        <button className="link small" onClick={onSignOut}>
          Sign out
        </button>
      </div>
    </nav>
  );
}
