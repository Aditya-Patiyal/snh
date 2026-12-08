import { useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react';
import { useApp, useCanEdit, useDoc, useSession } from '../store';
import { dashboards, fmt, latest, metricById, series, widgetsOf, type Stage, type Widget } from '../model';
import { BarChart, LineChart, Sparkline } from './charts';
import { Icon } from './icons';
import { PUBLISH_STEPS, usePublish } from './publish';

const STAGES: { id: Stage; label: string }[] = [
  { id: 'draft', label: 'Draft' },
  { id: 'review', label: 'In review' },
  { id: 'published', label: 'Published' },
];

export function Canvas() {
  const { engine } = useApp();
  const doc = useDoc();
  const [s, session] = useSession();
  const canEdit = useCanEdit();
  const scroller = useRef<HTMLDivElement>(null);
  const dash = s.dash ? dashboards(doc).find((d) => d.id === s.dash) : undefined;
  const widgets = widgetsOf(doc, s.dash);
  const [dragId, setDragId] = useState<string | null>(null);

  // Restore scroll position after a resume/handoff or when switching dashboards.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && s.dash) el.scrollTop = session.state.scroll[s.dash] ?? 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.restoreToken, s.dash, widgets.length > 0]);

  if (!dash) {
    return (
      <div className="canvas empty-state">
        <Icon name="layers" size={40} />
        <h2>Pick a dashboard</h2>
        <p>Choose one on the left{canEdit ? ', or create a new one' : ''}.</p>
      </div>
    );
  }

  const onScroll = () => {
    const top = Math.round(scroller.current?.scrollTop ?? 0);
    if (s.dash) session.update((st) => ({ scroll: { ...st.scroll, [s.dash!]: top } }));
  };

  const select = (e: MouseEvent, id: string) => {
    e.stopPropagation();
    const multi = e.shiftKey || e.metaKey || e.ctrlKey;
    session.update((st) => ({
      selection: multi ? (st.selection.includes(id) ? st.selection.filter((x) => x !== id) : [...st.selection, id]) : [id],
      panel: 'props',
    }));
  };

  const drop = (e: DragEvent, target: Widget) => {
    e.preventDefault();
    if (!dragId || dragId === target.id) return;
    const list = widgets.filter((w) => w.id !== dragId);
    const idx = list.findIndex((w) => w.id === target.id);
    const prev = list[idx - 1]?.order ?? target.order - 1;
    engine.set(`doc/w/${dragId}/order`, (prev + target.order) / 2);
    setDragId(null);
  };

  return (
    <div className="canvas" ref={scroller} onScroll={onScroll} onClick={() => s.selection.length && session.update({ selection: [] })}>
      <DashHeader dashId={dash.id} title={dash.title} stage={dash.stage ?? 'draft'} count={widgets.length} />
      {widgets.length === 0 ? (
        <div className="empty-state small">
          <p>No widgets yet.</p>
          {canEdit && (
            <button className="btn primary" onClick={() => openWizard(session)}>
              <Icon name="plus" /> Add your first widget
            </button>
          )}
        </div>
      ) : (
        <div className="grid">
          {widgets.map((w) => (
            <WidgetCard
              key={w.id}
              w={{ ...w, ...(s.drafts[w.id] ?? {}) }}
              dirty={!!s.drafts[w.id] && Object.keys(s.drafts[w.id]).length > 0}
              selected={s.selection.includes(w.id)}
              onSelect={(e) => select(e, w.id)}
              draggable={canEdit}
              dragging={dragId === w.id}
              onDragStart={() => setDragId(w.id)}
              onDragEnd={() => setDragId(null)}
              onDrop={(e) => drop(e, w)}
            />
          ))}
          {canEdit && (
            <button className="add-tile" onClick={(e) => (e.stopPropagation(), openWizard(session))}>
              <Icon name="plus" size={22} />
              Add widget
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function openWizard(session: ReturnType<typeof useSession>[1]) {
  session.update({
    wizard: {
      step: 0,
      form: { type: 'kpi', title: '', metric: 'revenue', size: 's', color: '#5b8cff', note: '' },
    },
  });
}

function DashHeader({ dashId, title, stage, count }: { dashId: string; title: string; stage: Stage; count: number }) {
  const { engine } = useApp();
  const canEdit = useCanEdit();
  const [s] = useSession();
  const publish = usePublish();
  const [name, setName] = useState<string | null>(null);
  const pending = s.pending?.dash === dashId ? s.pending : null;
  const stageIdx = STAGES.findIndex((x) => x.id === stage);

  const commitName = () => {
    if (name !== null && name.trim() && name.trim() !== title) engine.set(`doc/dash/${dashId}/title`, name.trim());
    setName(null);
  };

  return (
    <div className="dash-head" onClick={(e) => e.stopPropagation()}>
      <div className="dash-title-row">
        <input
          className="dash-title"
          aria-label="Dashboard name"
          value={name ?? title}
          disabled={!canEdit}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <span className="muted">{count} widgets</span>
      </div>

      <div className="workflow">
        <ol className="stepper" aria-label="Workflow stage">
          {STAGES.map((st, i) => (
            <li key={st.id} className={i < stageIdx ? 'done' : i === stageIdx ? 'current' : ''}>
              <span className="dot">{i < stageIdx ? <Icon name="check" size={12} /> : i + 1}</span>
              {st.label}
            </li>
          ))}
        </ol>
        {canEdit && !pending && (
          <div className="workflow-actions">
            {stage === 'draft' && (
              <button className="btn" onClick={() => engine.set(`doc/dash/${dashId}/stage`, 'review')}>
                Submit for review <Icon name="arrow" />
              </button>
            )}
            {stage === 'review' && (
              <>
                <button className="btn ghost" onClick={() => engine.set(`doc/dash/${dashId}/stage`, 'draft')}>
                  Back to draft
                </button>
                <button className="btn primary" onClick={() => publish.start(dashId)}>
                  <Icon name="bolt" /> Publish
                </button>
              </>
            )}
            {stage === 'published' && (
              <button className="btn ghost" onClick={() => engine.set(`doc/dash/${dashId}/stage`, 'draft')}>
                Unpublish
              </button>
            )}
          </div>
        )}
      </div>

      {pending && (
        <div className="publish-progress" role="status">
          <div className="pp-head">
            <strong>Publishing</strong>
            <span>
              Step {pending.step + 1} of {pending.total}: {PUBLISH_STEPS[pending.step]}
            </span>
            {!publish.running && (
              <span className="pp-actions">
                <span className="tag warn">Interrupted</span>
                <button className="btn small primary" onClick={() => publish.resume()} disabled={!canEdit}>
                  <Icon name="play" size={12} /> Resume from step {pending.step + 1}
                </button>
                <button className="btn small ghost" onClick={() => publish.cancel()}>
                  Cancel
                </button>
              </span>
            )}
          </div>
          <div className="pp-bar">
            {PUBLISH_STEPS.map((label, i) => (
              <div key={label} className={i < pending.step ? 'done' : i === pending.step ? (publish.running ? 'active' : 'stalled') : ''} title={label} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function WidgetCard(props: {
  w: Widget;
  dirty: boolean;
  selected: boolean;
  onSelect: (e: MouseEvent) => void;
  draggable: boolean;
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDrop: (e: DragEvent) => void;
}) {
  const { w } = props;
  const m = metricById(w.metric);
  const data = series(w.metric);
  const v = latest(w.metric);
  const prev = data[data.length - 8];
  const delta = ((v - prev) / prev) * 100;
  const goodWhenDown = ['failed_tx', 'latency', 'churn', 'cost'].includes(w.metric);
  const good = goodWhenDown ? delta <= 0 : delta >= 0;
  const format = (x: number) => fmt(w.metric, x);

  return (
    <article
      className={`card size-${w.size} ${props.selected ? 'selected' : ''} ${props.dragging ? 'dragging' : ''}`}
      style={{ ['--accent' as string]: w.color }}
      onClick={props.onSelect}
      draggable={props.draggable}
      onDragStart={props.onDragStart}
      onDragEnd={props.onDragEnd}
      onDragOver={(e) => e.preventDefault()}
      onDrop={props.onDrop}
      tabIndex={0}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && props.onSelect(e as unknown as MouseEvent)}
      aria-selected={props.selected}
    >
      <header>
        {props.draggable && <Icon name="grip" className="grip" />}
        <h3>{w.title || 'Untitled widget'}</h3>
        {props.dirty && <span className="tag draft">Unsaved</span>}
      </header>
      {w.type === 'kpi' && (
        <div className="kpi">
          <div className="kpi-value">{format(v)}</div>
          <div className={`kpi-delta ${good ? 'good' : 'bad'}`}>
            {delta >= 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(1)}% <span>vs last week</span>
          </div>
          <Sparkline data={data} color={w.color} />
        </div>
      )}
      {w.type === 'line' && <LineChart data={data} color={w.color} format={format} />}
      {w.type === 'bar' && <BarChart data={data} color={w.color} format={format} />}
      {w.type === 'table' && (
        <table className="mini-table">
          <thead>
            <tr>
              <th>Day</th>
              <th>{m.label}</th>
            </tr>
          </thead>
          <tbody>
            {data
              .slice(-7)
              .reverse()
              .map((x, i) => (
                <tr key={i}>
                  <td>{i === 0 ? 'Today' : `${i} day${i > 1 ? 's' : ''} ago`}</td>
                  <td>{format(x)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
      {w.type === 'note' && <p className="note">{w.note || 'Empty note'}</p>}
      {w.type !== 'note' && <footer className="muted">{m.label}</footer>}
    </article>
  );
}
