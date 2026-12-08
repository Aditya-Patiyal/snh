// "State X-ray": a live look inside the sync engine, for demos and judges.
import { useState } from 'react';
import { decodeHlc } from '../../../shared/hlc.js';
import { useEngine, useSession } from '../store';
import { Icon } from './icons';

type Tab = 'session' | 'log' | 'outbox' | 'replica';

const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour12: false });
const preview = (v: unknown) => {
  const s = JSON.stringify(v);
  return s && s.length > 70 ? `${s.slice(0, 70)}…` : s;
};

export function XRay({ onClose }: { onClose: () => void }) {
  const engine = useEngine();
  const [s] = useSession();
  const [tab, setTab] = useState<Tab>('log');
  const outbox = [...engine.outbox.values()];
  const keys = [...engine.entries.keys()];

  return (
    <aside className="xray" aria-label="State X-ray">
      <div className="xray-head">
        <b>
          <Icon name="eye" /> State X-ray
        </b>
        <div className="tabs mini">
          {(['log', 'session', 'outbox', 'replica'] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>
              {{ log: 'Sync log', session: 'Session', outbox: `Outbox (${outbox.length})`, replica: 'Replica' }[t]}
            </button>
          ))}
        </div>
        <button className="icon-btn" onClick={onClose} aria-label="Close X-ray">
          <Icon name="x" />
        </button>
      </div>
      <div className="xray-body">
        {tab === 'log' && (
          <ul className="log">
            {[...engine.log].reverse().map((e) => (
              <li key={e.id} className={`k-${e.kind}`}>
                <time>{time(e.at)}</time>
                <span className="kind">{e.kind}</span>
                <span>{e.text}</span>
              </li>
            ))}
          </ul>
        )}
        {tab === 'session' && (
          <>
            <p className="muted small">
              Your operational context, stored under <code>session/{engine.id.user}/</code>. This is what gets reconstructed on any device.
            </p>
            <pre>{JSON.stringify(s, null, 2)}</pre>
          </>
        )}
        {tab === 'outbox' && (
          <>
            <p className="muted small">
              Changes saved on this device but not yet confirmed by the server. Repeated edits to one key are merged into a single change —{' '}
              <b>{engine.stats.coalesced}</b> merged so far.
            </p>
            {outbox.length === 0 ? (
              <p className="muted">Empty — everything is synced.</p>
            ) : (
              <table className="xt">
                <thead>
                  <tr>
                    <th>Key</th>
                    <th>Value</th>
                    <th>Clock</th>
                  </tr>
                </thead>
                <tbody>
                  {outbox.map((op) => {
                    const h = decodeHlc(op.hlc);
                    return (
                      <tr key={op.key}>
                        <td className="mono">{op.key}</td>
                        <td className="mono">{preview(op.value)}</td>
                        <td className="mono">
                          {time(h.ms)}.{h.counter}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </>
        )}
        {tab === 'replica' && (
          <dl className="stats">
            <dt>Status</dt>
            <dd>{engine.status}{engine.simulatedOffline ? ' (simulated)' : ''}</dd>
            <dt>Keys in local replica</dt>
            <dd>
              {keys.length} ({keys.filter((k) => k.startsWith('doc/')).length} doc · {keys.filter((k) => k.startsWith('session/')).length} session ·{' '}
              {keys.filter((k) => k.startsWith('acl/')).length} acl)
            </dd>
            <dt>Restored from IndexedDB at start</dt>
            <dd>{engine.loadedFromDisk} keys</dd>
            <dt>Last server sequence</dt>
            <dd>#{engine.lastSeq}</dd>
            <dt>Hybrid logical clock</dt>
            <dd className="mono">{engine.clock.ms ? `${time(engine.clock.ms)} · counter ${engine.clock.counter}` : '—'}</dd>
            <dt>Local edits</dt>
            <dd>{engine.stats.localOps}</dd>
            <dt>Merged before sending</dt>
            <dd>{engine.stats.coalesced}</dd>
            <dt>Pushed / pulled</dt>
            <dd>
              {engine.stats.pushed} / {engine.stats.pulled}
            </dd>
            <dt>Received from other tabs</dt>
            <dd>{engine.stats.tabOps}</dd>
            <dt>Conflicts seen / rejected by server</dt>
            <dd>
              {engine.stats.conflicts} / {engine.stats.rejected}
            </dd>
            <dt>Identity</dt>
            <dd className="mono">
              {engine.id.user} · {engine.id.dev} · {engine.id.tab}
            </dd>
          </dl>
        )}
      </div>
    </aside>
  );
}
