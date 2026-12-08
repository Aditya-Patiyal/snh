// Domain model for the demo app — a collaborative dashboard designer.
// Everything here is plain data in the synced LWW map under "doc/".

import type { SyncEngine } from '../sync/engine';

export type Stage = 'draft' | 'review' | 'published';
export type WidgetType = 'kpi' | 'line' | 'bar' | 'table' | 'note';
export type Size = 's' | 'm' | 'l';

export interface Dashboard {
  id: string;
  title: string;
  stage: Stage;
  createdAt: number;
  order: number;
  deleted?: boolean;
  publishedAt?: number;
}

export interface Widget {
  id: string;
  dash: string;
  type: WidgetType;
  title: string;
  metric: string;
  size: Size;
  color: string;
  note: string;
  order: number;
  deleted?: boolean;
}

export type WidgetFields = Pick<Widget, 'type' | 'title' | 'metric' | 'size' | 'color' | 'note'>;
export const EDITABLE: (keyof WidgetFields)[] = ['title', 'type', 'metric', 'size', 'color', 'note'];

export const WIDGET_TYPES: { id: WidgetType; label: string; hint: string }[] = [
  { id: 'kpi', label: 'KPI', hint: 'One big number with trend' },
  { id: 'line', label: 'Line chart', hint: 'Trend over 30 days' },
  { id: 'bar', label: 'Bar chart', hint: 'Compare recent days' },
  { id: 'table', label: 'Table', hint: 'Last 7 days, exact values' },
  { id: 'note', label: 'Note', hint: 'Free text for context' },
];

export const COLORS = ['#5b8cff', '#2fd3a7', '#f5a524', '#f25f7a', '#a37bff', '#3ec6f2'];

export interface Metric {
  id: string;
  label: string;
  unit: '' | '$' | '%' | 'ms';
  base: number;
  vol: number;
  trend: number;
}

export const METRICS: Metric[] = [
  { id: 'revenue', label: 'Revenue', unit: '$', base: 48200, vol: 0.08, trend: 0.006 },
  { id: 'cost', label: 'Cost', unit: '$', base: 31800, vol: 0.05, trend: 0.002 },
  { id: 'orders', label: 'Orders', unit: '', base: 1240, vol: 0.1, trend: 0.004 },
  { id: 'users', label: 'Active users', unit: '', base: 8650, vol: 0.06, trend: 0.005 },
  { id: 'failed_tx', label: 'Failed transactions', unit: '', base: 38, vol: 0.35, trend: -0.004 },
  { id: 'conversion', label: 'Conversion rate', unit: '%', base: 3.4, vol: 0.07, trend: 0.003 },
  { id: 'latency', label: 'API latency p95', unit: 'ms', base: 220, vol: 0.12, trend: -0.002 },
  { id: 'churn', label: 'Churn', unit: '%', base: 2.1, vol: 0.09, trend: -0.003 },
];

export const metricById = (id: string) => METRICS.find((m) => m.id === id) ?? METRICS[0];

/** Deterministic pseudo-random series so every device draws identical charts. */
export function series(metricId: string, days = 30): number[] {
  const m = metricById(metricId);
  let seed = [...metricId].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const out: number[] = [];
  let v = m.base;
  for (let i = 0; i < days; i++) {
    v = v * (1 + m.trend) * (1 + (rand() - 0.5) * m.vol);
    out.push(m.unit === '%' ? Math.round(v * 100) / 100 : Math.round(v));
  }
  return out;
}

export function latest(metricId: string) {
  const s = series(metricId);
  return s[s.length - 1];
}

export function fmt(metricId: string, v: number) {
  const m = metricById(metricId);
  if (m.unit === '%') return `${v.toFixed(2)}%`;
  if (m.unit === 'ms') return `${Math.round(v)} ms`;
  const abs = Math.abs(v);
  const s = abs >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : abs >= 1e4 ? `${(v / 1e3).toFixed(1)}k` : Math.round(v).toLocaleString();
  return m.unit === '$' ? `$${s}` : s;
}

export const uid = (p: string) => p + Math.random().toString(36).slice(2, 10);

// ------------------------------------------------------------------ queries

export function dashboards(doc: any): Dashboard[] {
  return Object.entries<any>(doc.dash ?? {})
    .map(([id, d]) => ({ id, ...d }) as Dashboard)
    .filter((d) => !d.deleted && d.title !== undefined)
    .sort((a, b) => a.order - b.order);
}

export function widgetsOf(doc: any, dash: string | null): Widget[] {
  if (!dash) return [];
  return Object.entries<any>(doc.w ?? {})
    .map(([id, w]) => ({ id, ...w }) as Widget)
    .filter((w) => w.dash === dash && !w.deleted && w.type)
    .sort((a, b) => a.order - b.order);
}

export interface Conflict {
  id: string;
  key: string;
  winner: { value: unknown; user: string; deviceName: string };
  loser: { value: unknown; user: string; deviceName: string };
  at: number;
  resolved: boolean;
}

export function conflicts(doc: any): Conflict[] {
  return Object.entries<any>(doc.conflicts ?? {})
    .map(([id, c]) => ({ id, ...c }) as Conflict)
    .sort((a, b) => b.at - a.at);
}

/** "doc/w/wabc/title" → "Widget “Revenue” · title" */
export function describeKey(doc: any, key: string) {
  const p = key.split('/');
  if (p[1] === 'w') return `Widget “${doc.w?.[p[2]]?.title ?? p[2]}” · ${p[3]}`;
  if (p[1] === 'dash') return `Dashboard “${doc.dash?.[p[2]]?.title ?? p[2]}” · ${p[3]}`;
  return key;
}

// ------------------------------------------------------------------ commands

export function createDashboard(engine: SyncEngine, title: string, order = Date.now()) {
  const id = uid('d');
  engine.setMany({
    [`doc/dash/${id}/title`]: title,
    [`doc/dash/${id}/stage`]: 'draft',
    [`doc/dash/${id}/createdAt`]: Date.now(),
    [`doc/dash/${id}/order`]: order,
  });
  return id;
}

export function createWidget(engine: SyncEngine, dash: string, f: WidgetFields, order: number) {
  const id = uid('w');
  const changes: Record<string, unknown> = { [`doc/w/${id}/dash`]: dash, [`doc/w/${id}/order`]: order };
  for (const k of EDITABLE) changes[`doc/w/${id}/${k}`] = f[k];
  engine.setMany(changes);
  return id;
}

export function seedDemo(engine: SyncEngine) {
  const a = createDashboard(engine, 'Q3 Revenue Overview', 1);
  const b = createDashboard(engine, 'Payments Health', 2);
  const W = (dash: string, order: number, f: Partial<WidgetFields>) =>
    createWidget(engine, dash, { type: 'kpi', title: '', metric: 'revenue', size: 's', color: COLORS[0], note: '', ...f }, order);
  W(a, 1, { type: 'kpi', title: 'Revenue', metric: 'revenue', color: COLORS[0] });
  W(a, 2, { type: 'kpi', title: 'Orders', metric: 'orders', color: COLORS[1] });
  W(a, 3, { type: 'kpi', title: 'Conversion', metric: 'conversion', color: COLORS[4] });
  W(a, 4, { type: 'line', title: 'Revenue trend', metric: 'revenue', size: 'l', color: COLORS[0] });
  W(a, 5, { type: 'bar', title: 'Daily orders', metric: 'orders', size: 'm', color: COLORS[1] });
  W(a, 6, { type: 'note', title: 'Q3 goals', size: 'm', color: COLORS[2], note: 'Hit $1.6M revenue for the quarter.\nKeep conversion above 3.2%.\nShip the new checkout by week 10.' });
  W(a, 7, { type: 'table', title: 'Active users — last 7 days', metric: 'users', size: 'm', color: COLORS[5] });
  W(a, 8, { type: 'line', title: 'Cost trend', metric: 'cost', size: 'm', color: COLORS[3] });
  W(b, 1, { type: 'kpi', title: 'Failed transactions', metric: 'failed_tx', color: COLORS[3] });
  W(b, 2, { type: 'kpi', title: 'API latency p95', metric: 'latency', color: COLORS[2] });
  W(b, 3, { type: 'line', title: 'Failed transactions — 30 days', metric: 'failed_tx', size: 'l', color: COLORS[3] });
  W(b, 4, { type: 'bar', title: 'Latency by day', metric: 'latency', size: 'm', color: COLORS[2] });
  W(b, 5, { type: 'note', title: 'On-call notes', size: 'm', color: COLORS[4], note: 'Spike on day 18 traced to the card-network timeout.\nRetry policy changed; watch for regressions.' });
  return a;
}
