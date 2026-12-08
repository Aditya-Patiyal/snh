// A tiny arithmetic evaluator (tokenizer + recursive-descent parser) — no eval().
// Supports + - * / % ^, parentheses, unary minus, and metric names as
// variables (e.g. "revenue - cost", "(revenue / orders) * 1.18").

import { METRICS, latest } from './model';

type Tok = { t: 'num'; v: number } | { t: 'id'; v: string } | { t: 'op'; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
    } else if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < src.length && /[0-9._]/.test(src[j])) j++;
      const n = Number(src.slice(i, j).replace(/_/g, ''));
      if (Number.isNaN(n)) throw new Error(`Bad number “${src.slice(i, j)}”`);
      out.push({ t: 'num', v: n });
      i = j;
    } else if (/[a-z_]/i.test(c)) {
      let j = i;
      while (j < src.length && /[a-z0-9_]/i.test(src[j])) j++;
      out.push({ t: 'id', v: src.slice(i, j).toLowerCase() });
      i = j;
    } else if ('+-*/%^()'.includes(c)) {
      out.push({ t: 'op', v: c });
      i++;
    } else {
      throw new Error(`Unexpected “${c}”`);
    }
  }
  return out;
}

export function evaluate(src: string): number {
  const toks = tokenize(src);
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.t === 'op' && peek()!.v === v;

  // expr := term (('+'|'-') term)*
  const expr = (): number => {
    let v = term();
    while (isOp('+') || isOp('-')) {
      const op = toks[p++].v;
      const r = term();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  };
  // term := power (('*'|'/'|'%') power)*
  const term = (): number => {
    let v = power();
    while (isOp('*') || isOp('/') || isOp('%')) {
      const op = toks[p++].v;
      const r = power();
      if ((op === '/' || op === '%') && r === 0) throw new Error('Division by zero');
      v = op === '*' ? v * r : op === '/' ? v / r : v % r;
    }
    return v;
  };
  // power := unary ('^' power)?   (right-associative)
  const power = (): number => {
    const b = unary();
    if (isOp('^')) {
      p++;
      return b ** power();
    }
    return b;
  };
  const unary = (): number => {
    if (isOp('-')) {
      p++;
      return -unary();
    }
    if (isOp('+')) {
      p++;
      return unary();
    }
    return atom();
  };
  const atom = (): number => {
    const t = toks[p++];
    if (!t) throw new Error('Expression ends early');
    if (t.t === 'num') return t.v;
    if (t.t === 'id') {
      const m = METRICS.find((m) => m.id === t.v);
      if (!m) throw new Error(`Unknown metric “${t.v}”`);
      return latest(m.id);
    }
    if (t.v === '(') {
      const v = expr();
      if (!isOp(')')) throw new Error('Missing “)”');
      p++;
      return v;
    }
    throw new Error(`Unexpected “${t.v}”`);
  };

  if (!toks.length) throw new Error('Empty');
  const v = expr();
  if (p < toks.length) throw new Error(`Unexpected “${(toks[p] as any).v}”`);
  return v;
}

export function formatNumber(n: number) {
  if (!Number.isFinite(n)) return String(n);
  return Math.abs(n) >= 1000 || Number.isInteger(n)
    ? n.toLocaleString(undefined, { maximumFractionDigits: 2 })
    : n.toLocaleString(undefined, { maximumFractionDigits: 4 });
}
