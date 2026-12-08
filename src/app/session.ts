// The "resume" layer.
//
// Saved data (the dashboards) lives under doc/ and is shared by everyone.
// The user's *operational context* — where they were, what they had selected,
// how far through a workflow they were, what they had typed but not saved —
// lives under session/<user>/ and follows the PERSON across devices.
//
// Each tab keeps its own working copy and streams it to the synced store.
// It only *adopts* the synced copy when (a) it starts up (resume after crash,
// close, reload, or opening a new device) or (b) the user accepts a handoff
// from a device that was used more recently. That avoids two open screens
// fighting over scroll position while still letting you walk from one device
// to another and carry on exactly where you were.

import type { SyncEngine } from '../sync/engine';
import { tabId } from './identity';
import type { WidgetFields } from './model';

export type Panel = 'props' | 'calc' | 'team' | 'conflicts';

export interface WizardState {
  step: number;
  form: WidgetFields;
}

export interface PendingAction {
  action: 'publish';
  dash: string;
  step: number;
  total: number;
  startedAt: number;
}

export interface FocusState {
  id: string;
  start: number | null;
  end: number | null;
}

export interface SessionState {
  dash: string | null;
  selection: string[];
  panel: Panel;
  scroll: Record<string, number>;
  wizard: WizardState | null;
  drafts: Record<string, Partial<WidgetFields>>;
  calc: { expr: string; history: { expr: string; result: string; at: number }[] };
  pending: PendingAction | null;
  focus: FocusState | null;
}

export interface LastActive {
  dev: string;
  tab: string;
  deviceName: string;
  at: number;
}

export const defaultSession = (): SessionState => ({
  dash: null,
  selection: [],
  panel: 'props',
  scroll: {},
  wizard: null,
  drafts: {},
  calc: { expr: '', history: [] },
  pending: null,
  focus: null,
});

const FIELDS = Object.keys(defaultSession()) as (keyof SessionState)[];

/** How long to coalesce rapid changes before writing (ms). */
const DEBOUNCE: Partial<Record<keyof SessionState, number>> = {
  scroll: 250,
  focus: 250,
  drafts: 120,
  calc: 120,
};

export class SessionStore {
  state: SessionState = defaultSession();
  /** Incremented whenever state is adopted from elsewhere → triggers scroll/focus restore. */
  restoreToken = 0;
  adoptedAt = 0;
  lastLocalWrite = 0;
  dismissedHandoff = 0;

  private listeners = new Set<() => void>();
  private dirty = new Set<keyof SessionState>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dueAt = Infinity;

  private onHide = () => {
    if (document.visibilityState === 'hidden') this.flush();
  };
  private onPageHide = () => this.flush();

  constructor(private engine: SyncEngine) {
    window.addEventListener('pagehide', this.onPageHide);
    document.addEventListener('visibilitychange', this.onHide);
  }

  dispose() {
    this.flush();
    window.removeEventListener('pagehide', this.onPageHide);
    document.removeEventListener('visibilitychange', this.onHide);
  }

  private key(f: string) {
    return `session/${this.engine.id.user}/${f}`;
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = () => this.state;
  private notify() {
    for (const fn of this.listeners) fn();
  }

  /** The synced copy — whatever the most recent device left behind. */
  remote(): SessionState {
    const s = defaultSession();
    for (const f of FIELDS) {
      const v = this.engine.get(this.key(f));
      if (v !== undefined) (s as any)[f] = v;
    }
    return s;
  }

  remoteLastActive(): LastActive | undefined {
    return this.engine.get<LastActive>(this.key('lastActive'));
  }

  hasRemote() {
    return !!this.remoteLastActive();
  }

  update(patch: Partial<SessionState> | ((s: SessionState) => Partial<SessionState>)) {
    const p = typeof patch === 'function' ? patch(this.state) : patch;
    this.state = { ...this.state, ...p };
    this.notify();

    // If another tab/device wrote last, write our whole snapshot so the synced
    // session stays coherent instead of becoming a mix of two devices.
    const la = this.remoteLastActive();
    const takeover = !!la && la.tab !== tabId;
    const fields = takeover ? FIELDS : (Object.keys(p) as (keyof SessionState)[]);
    let delay = Infinity;
    for (const f of fields) {
      this.dirty.add(f);
      delay = Math.min(delay, DEBOUNCE[f] ?? 0);
    }
    this.lastLocalWrite = Date.now();
    this.schedule(delay);
  }

  private schedule(delay: number) {
    const due = Date.now() + delay;
    if (due >= this.dueAt) return;
    clearTimeout(this.timer);
    this.dueAt = due;
    this.timer = setTimeout(() => this.flush(), delay);
  }

  flush() {
    clearTimeout(this.timer);
    this.dueAt = Infinity;
    if (!this.dirty.size) return;
    const changes: Record<string, unknown> = {};
    for (const f of this.dirty) changes[this.key(f)] = this.state[f];
    this.dirty.clear();
    const { dev, deviceName } = this.engine.id;
    changes[this.key('lastActive')] = { dev, tab: tabId, deviceName, at: Date.now() } satisfies LastActive;
    this.engine.setMany(changes);
  }

  /** Replace the working copy with the synced one (resume / accept handoff). */
  adopt(): SessionState {
    this.state = this.remote();
    this.restoreToken++;
    this.adoptedAt = Date.now();
    this.notify();
    return this.state;
  }

  /** A newer session from another tab/device that this tab hasn't taken. */
  pendingHandoff(): LastActive | null {
    const la = this.remoteLastActive();
    if (!la || la.tab === tabId) return null;
    if (la.at <= this.lastLocalWrite || la.at <= this.adoptedAt || la.at <= this.dismissedHandoff) return null;
    return la;
  }

  /** Start over — for "Start fresh" on the resume banner. */
  reset() {
    this.state = { ...defaultSession(), dash: this.state.dash };
    this.restoreToken++;
    this.update({ ...this.state });
  }
}

// ------------------------------------------------------------------ summary

export interface ResumeSummary {
  from: LastActive | undefined;
  sameDevice: boolean;
  items: { kind: string; label: string }[];
  warnings: string[];
}

export function summarize(
  s: SessionState,
  doc: any,
  role: string | undefined,
  myDev: string,
  from: LastActive | undefined,
): ResumeSummary {
  const items: ResumeSummary['items'] = [];
  const warnings: string[] = [];
  const dash = s.dash ? doc.dash?.[s.dash] : null;

  if (dash && !dash.deleted) items.push({ kind: 'nav', label: `Editing “${dash.title}”` });
  if (dash && s.dash) {
    const stage = dash.stage ?? 'draft';
    items.push({ kind: 'stage', label: `Workflow stage: ${stage[0].toUpperCase()}${stage.slice(1)}` });
  }
  if (s.wizard) {
    const names = ['Type', 'Data', 'Look', 'Review'];
    items.push({ kind: 'wizard', label: `Add-widget wizard · step ${s.wizard.step + 1}/4 (${names[s.wizard.step]})` });
  }
  const draftCount = Object.values(s.drafts).reduce((n, d) => n + Object.keys(d ?? {}).length, 0);
  if (draftCount) items.push({ kind: 'draft', label: `${draftCount} unsaved change${draftCount > 1 ? 's' : ''}` });
  const sel = s.selection.filter((id) => doc.w?.[id] && !doc.w[id].deleted);
  if (sel.length) {
    const names = sel.slice(0, 2).map((id) => `“${doc.w[id].title || 'Untitled'}”`);
    items.push({ kind: 'select', label: `Selected ${names.join(', ')}${sel.length > 2 ? ` +${sel.length - 2}` : ''}` });
  }
  if (s.calc.expr.trim()) items.push({ kind: 'calc', label: `Calculation in progress: ${s.calc.expr.trim().slice(0, 32)}` });
  if (s.pending) {
    const d = doc.dash?.[s.pending.dash];
    items.push({ kind: 'pending', label: `Publishing “${d?.title ?? 'dashboard'}” stopped at step ${s.pending.step + 1}/${s.pending.total}` });
  }
  if (s.dash && (s.scroll[s.dash] ?? 0) > 40) items.push({ kind: 'scroll', label: 'Scroll position' });
  if (s.focus) items.push({ kind: 'focus', label: 'Cursor position in the field you were typing in' });

  if (role === 'viewer' && (draftCount || s.wizard || s.pending))
    warnings.push('Your access changed to View-only while you were away — unfinished edits are kept here but can’t be saved.');
  if (s.dash && dash?.deleted) warnings.push('The dashboard you were on has since been deleted.');
  const missing = Object.keys(s.drafts).filter((id) => !doc.w?.[id] || doc.w[id].deleted);
  if (missing.length) warnings.push(`${missing.length} widget(s) you had unsaved edits on were deleted by someone else.`);

  return { from, sameDevice: from?.dev === myDev, items, warnings };
}

export function ago(at: number) {
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}
