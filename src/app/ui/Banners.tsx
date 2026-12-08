import { useEffect, useState } from 'react';
import { useApp, useEngine, useSession } from '../store';
import { ago, summarize, type ResumeSummary } from '../session';
import { Icon, deviceIcon } from './icons';

const KIND_ICON: Record<string, string> = {
  nav: 'layers',
  stage: 'arrow',
  wizard: 'play',
  draft: 'sliders',
  select: 'check',
  calc: 'calc',
  pending: 'bolt',
  scroll: 'menu',
  focus: 'eye',
};

/** Shown once after startup: "here's what we reconstructed for you". */
export function ResumeBanner({ summary, onDismiss, onFresh }: { summary: ResumeSummary; onDismiss: () => void; onFresh: () => void }) {
  const { from } = summary;
  return (
    <section className="resume" role="status" aria-live="polite">
      <div className="resume-head">
        <Icon name="restore" size={20} />
        <div>
          <h2>Welcome back — you’re right where you left off.</h2>
          {from && (
            <p className="muted">
              Reconstructed from your session on{' '}
              <b>
                <Icon name={deviceIcon(from.deviceName)} size={12} /> {summary.sameDevice ? 'this device' : from.deviceName}
              </b>{' '}
              · {ago(from.at)}
            </p>
          )}
        </div>
        <div className="resume-actions">
          <button className="btn ghost small" onClick={onFresh}>
            Start fresh
          </button>
          <button className="icon-btn" onClick={onDismiss} aria-label="Dismiss">
            <Icon name="x" />
          </button>
        </div>
      </div>
      <ul className="restored">
        {summary.items.map((it) => (
          <li key={it.kind + it.label}>
            <Icon name={KIND_ICON[it.kind] ?? 'check'} size={13} />
            {it.label}
          </li>
        ))}
      </ul>
      {summary.warnings.map((w) => (
        <div key={w} className="callout warn">
          <Icon name="alert" /> {w}
        </div>
      ))}
    </section>
  );
}

/** Another device/tab has a newer session than this one. Offer to continue it here. */
export function HandoffBanner() {
  const engine = useEngine();
  const { session } = useApp();
  const [, force] = useState(0);
  useSession();
  // Re-evaluate on a timer too, so "x seconds ago" stays fresh.
  useEffect(() => {
    const t = setInterval(() => force((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, []);
  const la = session.pendingHandoff();
  if (!la) return null;
  const remote = session.remote();
  const sum = summarize(remote, engine.view('doc/'), engine.role, engine.id.dev, la);
  const sameDevice = la.dev === engine.id.dev;
  return (
    <section className="handoff" role="status">
      <Icon name={deviceIcon(la.deviceName)} size={20} />
      <div>
        <b>
          Continue from {sameDevice ? 'your other tab' : la.deviceName}?
        </b>
        <span className="muted small">
          {' '}
          · active {ago(la.at)} — {sum.items.slice(0, 3).map((i) => i.label).join(' · ') || 'nothing in progress'}
        </span>
      </div>
      <button className="btn primary small" onClick={() => session.adopt()}>
        Continue here
      </button>
      <button className="icon-btn" aria-label="Dismiss" onClick={() => ((session.dismissedHandoff = la.at), force((n) => n + 1))}>
        <Icon name="x" />
      </button>
    </section>
  );
}
