import { useState, type FocusEvent, type SyntheticEvent } from 'react';
import { decodeHlc } from '../../../shared/hlc.js';
import { useApp, useCanEdit, useDoc, useEngine, useSession } from '../store';
import { COLORS, EDITABLE, METRICS, WIDGET_TYPES, conflicts, describeKey, type WidgetFields } from '../model';
import { evaluate, formatNumber } from '../calc';
import { ago, type Panel } from '../session';
import { Icon, deviceIcon } from './icons';

// ------------------------------------------------------------ focus tracking

/** Props that make an input report focus + caret position into the session. */
export function useTracked(id: string) {
  const [, session] = useSession();
  const report = (e: SyntheticEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const el = e.currentTarget;
    session.update({ focus: { id, start: el.selectionStart, end: el.selectionEnd } });
  };
  return {
    id,
    'data-track': '',
    onFocus: report,
    onInput: report,
    onBlur: (e: FocusEvent) => {
      // Window lost focus (app switch, device locked) ≠ the user leaving the field.
      if (!document.hasFocus() || document.visibilityState === 'hidden') return;
      if (session.state.focus?.id === e.currentTarget.id) session.update({ focus: null });
    },
  };
}

// ------------------------------------------------------------ container

export function RightPanel({ onClose }: { onClose?: () => void }) {
  const doc = useDoc();
  const [s, session] = useSession();
  const open = conflicts(doc).filter((c) => !c.resolved).length;
  const tabs: { id: Panel; label: string; icon: string; badge?: number }[] = [
    { id: 'props', label: 'Properties', icon: 'sliders' },
    { id: 'calc', label: 'Calculator', icon: 'calc' },
    { id: 'team', label: 'Team', icon: 'users' },
    { id: 'conflicts', label: 'Conflicts', icon: 'merge', badge: open },
  ];
  return (
    <aside className="panel" aria-label="Inspector">
      <div className="tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} role="tab" aria-selected={s.panel === t.id} className={s.panel === t.id ? 'on' : ''} onClick={() => session.update({ panel: t.id })} title={t.label}>
            <Icon name={t.icon} />
            <span>{t.label}</span>
            {!!t.badge && <b className="badge">{t.badge}</b>}
          </button>
        ))}
        {onClose && (
          <button className="icon-btn close-panel" onClick={onClose} aria-label="Close panel">
            <Icon name="x" />
          </button>
        )}
      </div>
      <div className="panel-body">
        {s.panel === 'props' && <PropsPanel />}
        {s.panel === 'calc' && <CalcPanel />}
        {s.panel === 'team' && <TeamPanel />}
        {s.panel === 'conflicts' && <ConflictsPanel />}
      </div>
    </aside>
  );
}

// ------------------------------------------------------------ properties

function PropsPanel() {
  const engine = useEngine();
  const { toast } = useApp();
  const doc = engine.view('doc/');
  const [s, session] = useSession();
  const canEdit = useCanEdit();
  const sel = s.selection.filter((id) => doc.w?.[id] && !doc.w[id].deleted);
  const titleField = useTracked('prop-title');
  const noteField = useTracked('prop-note');

  const orphanDrafts = Object.keys(s.drafts).filter((id) => !sel.includes(id) && doc.w?.[id] && !doc.w[id].deleted);

  if (!sel.length) {
    return (
      <div className="panel-empty">
        <Icon name="sliders" size={28} />
        <p>Select a widget to edit it.</p>
        <p className="muted small">Shift-click to select several.</p>
        {orphanDrafts.length > 0 && (
          <div className="callout">
            <strong>{orphanDrafts.length} widget(s) have unsaved changes</strong>
            {orphanDrafts.map((id) => (
              <button key={id} className="link" onClick={() => session.update({ selection: [id] })}>
                {doc.w[id].title || 'Untitled'} →
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (sel.length > 1) {
    return (
      <div className="form">
        <h3>{sel.length} widgets selected</h3>
        <label>Colour for all</label>
        <div className="swatches">
          {COLORS.map((c) => (
            <button
              key={c}
              disabled={!canEdit}
              className="swatch"
              style={{ background: c }}
              aria-label={`Set colour ${c}`}
              onClick={() => engine.setMany(Object.fromEntries(sel.map((id) => [`doc/w/${id}/color`, c])))}
            />
          ))}
        </div>
        {canEdit && (
          <button
            className="btn danger"
            onClick={() => {
              engine.setMany(Object.fromEntries(sel.map((id) => [`doc/w/${id}/deleted`, true])));
              session.update({ selection: [] });
            }}
          >
            <Icon name="trash" /> Delete {sel.length} widgets
          </button>
        )}
      </div>
    );
  }

  const id = sel[0];
  const saved: WidgetFields = doc.w[id];
  const draft = s.drafts[id] ?? {};
  const val = <K extends keyof WidgetFields>(k: K): WidgetFields[K] => (draft[k] ?? saved[k]) as WidgetFields[K];
  const dirty = Object.keys(draft) as (keyof WidgetFields)[];

  const change = <K extends keyof WidgetFields>(k: K, v: WidgetFields[K]) =>
    session.update((st) => {
      const d: Partial<WidgetFields> = { ...(st.drafts[id] ?? {}) };
      if (v === saved[k]) delete d[k];
      else d[k] = v;
      const drafts = { ...st.drafts };
      if (Object.keys(d).length) drafts[id] = d;
      else delete drafts[id];
      return { drafts };
    });

  const dropDraft = () =>
    session.update((st) => {
      const drafts = { ...st.drafts };
      delete drafts[id];
      return { drafts };
    });

  const save = () => {
    engine.setMany(Object.fromEntries(dirty.map((k) => [`doc/w/${id}/${k}`, draft[k]])));
    dropDraft();
    toast(engine.online ? 'Saved and synced.' : 'Saved locally — will sync when you’re back online.', 'ok');
  };

  // Who touched this widget last?
  const last = EDITABLE.map((k) => engine.entry(`doc/w/${id}/${k}`))
    .filter(Boolean)
    .sort((a, b) => (a!.hlc < b!.hlc ? 1 : -1))[0];
  const lastDevice = last && engine.devices.find((d) => d.dev === last.dev)?.deviceName;
  const openConflicts = conflicts(doc).filter((c) => !c.resolved && c.key.startsWith(`doc/w/${id}/`));

  return (
    <div className="form">
      {!canEdit && (
        <div className="callout warn">
          <Icon name="lock" /> View-only access. You can look, but changes won’t be saved.
        </div>
      )}
      {openConflicts.length > 0 && (
        <button className="callout warn as-button" onClick={() => session.update({ panel: 'conflicts' })}>
          <Icon name="merge" /> {openConflicts.length} conflicting edit(s) on this widget — review
        </button>
      )}

      <label htmlFor="prop-title">Title {draft.title !== undefined && <i className="dot-draft" title="Unsaved" />}</label>
      <input {...titleField} value={val('title')} disabled={!canEdit} onChange={(e) => change('title', e.target.value)} />

      <label>Type {draft.type !== undefined && <i className="dot-draft" />}</label>
      <div className="seg">
        {WIDGET_TYPES.map((t) => (
          <button key={t.id} disabled={!canEdit} className={val('type') === t.id ? 'on' : ''} onClick={() => change('type', t.id)} title={t.hint}>
            {t.label}
          </button>
        ))}
      </div>

      {val('type') !== 'note' ? (
        <>
          <label htmlFor="prop-metric">Metric {draft.metric !== undefined && <i className="dot-draft" />}</label>
          <select id="prop-metric" value={val('metric')} disabled={!canEdit} onChange={(e) => change('metric', e.target.value)}>
            {METRICS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </>
      ) : (
        <>
          <label htmlFor="prop-note">Note text {draft.note !== undefined && <i className="dot-draft" />}</label>
          <textarea {...noteField} rows={5} value={val('note')} disabled={!canEdit} onChange={(e) => change('note', e.target.value)} />
        </>
      )}

      <label>Size {draft.size !== undefined && <i className="dot-draft" />}</label>
      <div className="seg">
        {(['s', 'm', 'l'] as const).map((z) => (
          <button key={z} disabled={!canEdit} className={val('size') === z ? 'on' : ''} onClick={() => change('size', z)}>
            {{ s: 'Small', m: 'Medium', l: 'Wide' }[z]}
          </button>
        ))}
      </div>

      <label>Colour {draft.color !== undefined && <i className="dot-draft" />}</label>
      <div className="swatches">
        {COLORS.map((c) => (
          <button key={c} disabled={!canEdit} className={`swatch ${val('color') === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Colour ${c}`} onClick={() => change('color', c)} />
        ))}
      </div>

      <div className={`save-bar ${dirty.length ? 'dirty' : ''}`}>
        {dirty.length ? (
          <>
            <span>
              <b>{dirty.length}</b> unsaved change{dirty.length > 1 ? 's' : ''}
            </span>
            <button className="btn ghost small" onClick={dropDraft}>
              Discard
            </button>
            <button className="btn primary small" onClick={save} disabled={!canEdit}>
              Save
            </button>
          </>
        ) : (
          <span className="muted small">All changes saved</span>
        )}
      </div>

      {last && (
        <p className="muted small meta">
          Last saved change by <b>{last.user}</b>
          {lastDevice ? ` on ${lastDevice}` : ''} · {ago(decodeHlc(last.hlc).ms)}
        </p>
      )}

      {canEdit && (
        <button
          className="btn danger ghost"
          onClick={() => {
            engine.set(`doc/w/${id}/deleted`, true);
            dropDraft();
            session.update((st) => ({ selection: st.selection.filter((x) => x !== id) }));
          }}
        >
          <Icon name="trash" /> Delete widget
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------ calculator

function CalcPanel() {
  const [s, session] = useSession();
  const field = useTracked('calc-expr');
  const { expr, history } = s.calc;
  let result: string | null = null;
  let error: string | null = null;
  if (expr.trim()) {
    try {
      result = formatNumber(evaluate(expr));
    } catch (e) {
      error = (e as Error).message;
    }
  }
  const setExpr = (v: string) => session.update((st) => ({ calc: { ...st.calc, expr: v } }));
  const pin = () =>
    result &&
    session.update((st) => ({ calc: { expr: st.calc.expr, history: [{ expr: st.calc.expr, result: result!, at: Date.now() }, ...st.calc.history].slice(0, 12) } }));

  return (
    <div className="form">
      <p className="muted small">
        Scratch calculations over live metrics. Half-typed formulas and pinned results follow you to your other devices.
      </p>
      <label htmlFor="calc-expr">Formula</label>
      <input
        {...field}
        className="mono"
        placeholder="(revenue - cost) / orders"
        value={expr}
        onChange={(e) => setExpr(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && pin()}
        autoComplete="off"
        spellCheck={false}
      />
      <div className={`calc-result ${error ? 'err' : ''}`}>{error ? error : result !== null ? `= ${result}` : 'Type a formula'}</div>
      <div className="chips">
        {METRICS.map((m) => (
          <button key={m.id} className="chip" onClick={() => setExpr(`${expr}${expr && !/[\s(+\-*/^%]$/.test(expr) ? ' ' : ''}${m.id}`)}>
            {m.id}
          </button>
        ))}
      </div>
      <button className="btn small" onClick={pin} disabled={!result}>
        Pin result
      </button>
      {history.length > 0 && (
        <>
          <label>
            Pinned{' '}
            <button className="link small" onClick={() => session.update((st) => ({ calc: { ...st.calc, history: [] } }))}>
              clear
            </button>
          </label>
          <ul className="history">
            {history.map((h) => (
              <li key={h.at} onClick={() => setExpr(h.expr)} title="Load this formula">
                <code>{h.expr}</code>
                <b>{h.result}</b>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------ team & permissions

function TeamPanel() {
  const engine = useEngine();
  const acl = engine.view<Record<string, string>>('acl/');
  const me = engine.id.user;
  const isOwner = engine.role === 'owner';
  const byUser = new Map<string, typeof engine.devices>();
  for (const d of engine.devices) byUser.set(d.user, [...(byUser.get(d.user) ?? []), d]);

  return (
    <div className="form">
      <p className="muted small">
        Permissions are part of the state you resume into. If your access changes while you’re away, StateSync tells you on return — and the server rejects edits you’re no longer
        allowed to make, even ones queued offline.
      </p>
      <ul className="people">
        {Object.entries(acl)
          .sort(([a], [b]) => (a === me ? -1 : b === me ? 1 : a.localeCompare(b)))
          .map(([user, role]) => {
            const devices = byUser.get(user) ?? [];
            const online = devices.some((d) => d.online);
            return (
              <li key={user}>
                <div className="person">
                  <span className={`avatar ${online ? 'online' : ''}`}>{user.slice(0, 1).toUpperCase()}</span>
                  <div>
                    <b>
                      {user}
                      {user === me && ' (you)'}
                    </b>
                    <div className="muted small">
                      {devices.length ? devices.map((d) => `${d.deviceName}${d.online ? ' ●' : ''}`).join(' · ') : 'No devices yet'}
                    </div>
                  </div>
                </div>
                {isOwner && user !== me ? (
                  <select value={role} onChange={(e) => engine.set(`acl/${user}`, e.target.value)} aria-label={`Role for ${user}`}>
                    <option value="editor">Editor</option>
                    <option value="viewer">Viewer</option>
                    <option value="owner">Owner</option>
                  </select>
                ) : (
                  <span className={`tag role-${role}`}>{role}</span>
                )}
              </li>
            );
          })}
      </ul>
      {!isOwner && <p className="muted small">Only the workspace owner can change roles.</p>}
    </div>
  );
}

// ------------------------------------------------------------ conflicts

const show = (v: unknown) => (typeof v === 'string' ? (v.length > 60 ? `“${v.slice(0, 60)}…”` : `“${v}”`) : JSON.stringify(v));

function ConflictsPanel() {
  const engine = useEngine();
  const doc = useDoc();
  const canEdit = useCanEdit();
  const [showResolved, setShowResolved] = useState(false);
  const all = conflicts(doc);
  const open = all.filter((c) => !c.resolved);
  const done = all.filter((c) => c.resolved);

  const resolve = (c: (typeof all)[number], choice: 'winner' | 'loser') => {
    const { id, ...rest } = c;
    const changes: Record<string, unknown> = { [`doc/conflicts/${id}`]: { ...rest, resolved: true, choice, by: engine.id.user } };
    if (choice === 'loser') changes[c.key] = c.loser.value;
    engine.setMany(changes);
  };

  return (
    <div className="form">
      <p className="muted small">
        When two devices change the same field without seeing each other’s edit (e.g. one was offline), the later edit wins automatically — but nothing is thrown away. The other
        version waits here.
      </p>
      {open.length === 0 && (
        <div className="panel-empty">
          <Icon name="check" size={26} />
          <p>No conflicts.</p>
          <p className="muted small">Try it: go offline on one device, edit the same widget title on both, then reconnect.</p>
        </div>
      )}
      {open.map((c) => (
        <div key={c.id} className="conflict">
          <div className="conflict-key">{describeKey(doc, c.key)}</div>
          <div className="conflict-opt winner">
            <span className="muted small">
              Current · {c.winner.user} on {c.winner.deviceName}
            </span>
            <div>{show(c.winner.value)}</div>
            <button className="btn small" disabled={!canEdit} onClick={() => resolve(c, 'winner')}>
              Keep this
            </button>
          </div>
          <div className="conflict-opt">
            <span className="muted small">
              Overwritten · {c.loser.user} on {c.loser.deviceName}
            </span>
            <div>{show(c.loser.value)}</div>
            <button className="btn small primary" disabled={!canEdit} onClick={() => resolve(c, 'loser')}>
              Use this instead
            </button>
          </div>
          <div className="muted small">{ago(c.at)}</div>
        </div>
      ))}
      {done.length > 0 && (
        <button className="link small" onClick={() => setShowResolved(!showResolved)}>
          {showResolved ? 'Hide' : 'Show'} {done.length} resolved
        </button>
      )}
      {showResolved &&
        done.slice(0, 10).map((c) => (
          <div key={c.id} className="conflict resolved">
            <div className="conflict-key">{describeKey(doc, c.key)}</div>
            <div className="muted small">
              Kept {show((c as any).choice === 'loser' ? c.loser.value : c.winner.value)}
              {(c as any).by ? ` · resolved by ${(c as any).by}` : ''}
            </div>
          </div>
        ))}
    </div>
  );
}

export function DeviceList() {
  const engine = useEngine();
  const doc = engine.view('doc/');
  const mine = engine.devices.filter((d) => d.user === engine.id.user).sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen);
  const routeLabel = (r: string | null) => {
    if (!r) return null;
    const t = doc.dash?.[r]?.title;
    return t ? `on “${t}”` : null;
  };
  return (
    <ul className="devices">
      {mine.map((d) => (
        <li key={d.dev} className={d.online ? 'online' : ''}>
          <Icon name={deviceIcon(d.deviceName)} />
          <div>
            <b>
              {d.deviceName}
              {d.dev === engine.id.dev && <span className="muted"> · this</span>}
            </b>
            <span className="muted small">
              {d.online ? `Online${d.tabs > 1 ? ` · ${d.tabs} tabs` : ''} ${routeLabel(d.route) ?? ''}` : `Last seen ${ago(d.lastSeen)}`}
            </span>
          </div>
        </li>
      ))}
      {!mine.length && <li className="muted small">Connect to see your devices.</li>}
    </ul>
  );
}
