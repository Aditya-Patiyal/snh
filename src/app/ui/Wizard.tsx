import { useApp, useCanEdit, useDoc, useSession } from '../store';
import { COLORS, METRICS, WIDGET_TYPES, createWidget, fmt, latest, widgetsOf, type WidgetFields } from '../model';
import { Icon } from './icons';
import { useTracked } from './Panels';

const STEPS = ['Type', 'Data', 'Look', 'Review'];

export function Wizard() {
  const { engine, toast } = useApp();
  const doc = useDoc();
  const [s, session] = useSession();
  const canEdit = useCanEdit();
  const titleField = useTracked('wiz-title');
  const noteField = useTracked('wiz-note');
  if (!s.wizard) return null;
  const { step, form } = s.wizard;

  const set = (patch: Partial<WidgetFields>) => session.update((st) => ({ wizard: st.wizard && { ...st.wizard, form: { ...st.wizard.form, ...patch } } }));
  const go = (n: number) => session.update((st) => ({ wizard: st.wizard && { ...st.wizard, step: n } }));
  const close = () => session.update({ wizard: null, focus: null });
  const finish = () => {
    if (!s.dash) return;
    const ws = widgetsOf(doc, s.dash);
    const order = (ws[ws.length - 1]?.order ?? 0) + 1;
    const title = form.title.trim() || (form.type === 'note' ? 'Note' : METRICS.find((m) => m.id === form.metric)!.label);
    const id = createWidget(engine, s.dash, { ...form, title }, order);
    session.update({ wizard: null, selection: [id], panel: 'props', focus: null });
    toast(`Added “${title}”.`, 'ok');
  };
  const canNext = step !== 1 || form.type === 'note' || !!form.metric;

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="wiz-h">
        <div className="modal-head">
          <h2 id="wiz-h">Add widget</h2>
          <button className="icon-btn" onClick={close} aria-label="Cancel">
            <Icon name="x" />
          </button>
        </div>
        <ol className="wiz-steps">
          {STEPS.map((label, i) => (
            <li key={label} className={i < step ? 'done' : i === step ? 'current' : ''}>
              <button onClick={() => i < step && go(i)} disabled={i > step}>
                <span>{i < step ? <Icon name="check" size={12} /> : i + 1}</span>
                {label}
              </button>
            </li>
          ))}
        </ol>

        <div className="modal-body">
          {step === 0 && (
            <div className="type-grid">
              {WIDGET_TYPES.map((t) => (
                <button key={t.id} className={`type-opt ${form.type === t.id ? 'on' : ''}`} onClick={() => set({ type: t.id })}>
                  <b>{t.label}</b>
                  <span className="muted small">{t.hint}</span>
                </button>
              ))}
            </div>
          )}

          {step === 1 && (
            <div className="form">
              <label htmlFor="wiz-title">Title</label>
              <input {...titleField} value={form.title} placeholder="e.g. Revenue this week" onChange={(e) => set({ title: e.target.value })} />
              {form.type === 'note' ? (
                <>
                  <label htmlFor="wiz-note">Note</label>
                  <textarea {...noteField} rows={5} value={form.note} onChange={(e) => set({ note: e.target.value })} />
                </>
              ) : (
                <>
                  <label>Metric</label>
                  <div className="metric-grid">
                    {METRICS.map((m) => (
                      <button key={m.id} className={`metric-opt ${form.metric === m.id ? 'on' : ''}`} onClick={() => set({ metric: m.id })}>
                        <span>{m.label}</span>
                        <b>{fmt(m.id, latest(m.id))}</b>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {step === 2 && (
            <div className="form">
              <label>Size</label>
              <div className="seg">
                {(['s', 'm', 'l'] as const).map((z) => (
                  <button key={z} className={form.size === z ? 'on' : ''} onClick={() => set({ size: z })}>
                    {{ s: 'Small', m: 'Medium', l: 'Wide' }[z]}
                  </button>
                ))}
              </div>
              <label>Colour</label>
              <div className="swatches">
                {COLORS.map((c) => (
                  <button key={c} className={`swatch ${form.color === c ? 'on' : ''}`} style={{ background: c }} aria-label={`Colour ${c}`} onClick={() => set({ color: c })} />
                ))}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="review">
              <dl>
                <dt>Type</dt>
                <dd>{WIDGET_TYPES.find((t) => t.id === form.type)?.label}</dd>
                <dt>Title</dt>
                <dd>{form.title || <span className="muted">(automatic)</span>}</dd>
                {form.type !== 'note' && (
                  <>
                    <dt>Metric</dt>
                    <dd>{METRICS.find((m) => m.id === form.metric)?.label}</dd>
                  </>
                )}
                <dt>Size</dt>
                <dd>{{ s: 'Small', m: 'Medium', l: 'Wide' }[form.size]}</dd>
                <dt>Colour</dt>
                <dd>
                  <i className="swatch inline" style={{ background: form.color }} />
                </dd>
              </dl>
              {!canEdit && (
                <div className="callout warn">
                  <Icon name="lock" /> You have view-only access, so this widget can’t be added.
                </div>
              )}
            </div>
          )}
        </div>

        <div className="modal-foot">
          <span className="muted small">
            <Icon name="sync" size={12} /> Progress saves as you go — close the tab, pick up on any device.
          </span>
          {step > 0 && (
            <button className="btn ghost" onClick={() => go(step - 1)}>
              Back
            </button>
          )}
          {step < 3 ? (
            <button className="btn primary" disabled={!canNext} onClick={() => go(step + 1)}>
              Next <Icon name="arrow" />
            </button>
          ) : (
            <button className="btn primary" disabled={!canEdit || !s.dash} onClick={finish}>
              <Icon name="check" /> Add to dashboard
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
