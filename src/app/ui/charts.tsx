// SVG charts drawn from scratch.

export function Sparkline({ data, color, height = 36 }: { data: number[]; color: string; height?: number }) {
  const w = 120;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const pts = data.map((v, i) => [(i / (data.length - 1)) * w, height - 2 - ((v - min) / (max - min || 1)) * (height - 4)]);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  return (
    <svg className="spark" viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={`${d}L${w},${height}L0,${height}Z`} fill={color} opacity={0.12} />
      <path d={d} fill="none" stroke={color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function LineChart({ data, color, format }: { data: number[]; color: string; format: (v: number) => string }) {
  const W = 600;
  const H = 180;
  const pad = { l: 8, r: 8, t: 12, b: 20 };
  const min = Math.min(...data) * 0.96;
  const max = Math.max(...data) * 1.02;
  const x = (i: number) => pad.l + (i / (data.length - 1)) * (W - pad.l - pad.r);
  const y = (v: number) => pad.t + (1 - (v - min) / (max - min || 1)) * (H - pad.t - pad.b);
  const d = data.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const grid = [0.25, 0.5, 0.75].map((f) => pad.t + f * (H - pad.t - pad.b));
  const last = data[data.length - 1];
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Trend, latest ${format(last)}`}>
        {grid.map((gy) => (
          <line key={gy} x1={pad.l} x2={W - pad.r} y1={gy} y2={gy} className="grid" />
        ))}
        <path d={`${d}L${x(data.length - 1)},${H - pad.b}L${x(0)},${H - pad.b}Z`} fill={color} opacity={0.1} />
        <path d={d} fill="none" stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" />
        <circle cx={x(data.length - 1)} cy={y(last)} r={3.5} fill={color} />
      </svg>
      <div className="chart-axis">
        <span>30 days ago</span>
        <span>{format(last)} today</span>
      </div>
    </div>
  );
}

export function BarChart({ data, color, format }: { data: number[]; color: string; format: (v: number) => string }) {
  const days = data.slice(-10);
  const max = Math.max(...days);
  const min = Math.min(...days);
  // Scale to the data's range so day-to-day differences are actually visible.
  const h = (v: number) => 18 + 82 * ((v - min) / (max - min || 1));
  return (
    <div className="bars" role="img" aria-label={`Last ${days.length} days`}>
      {days.map((v, i) => (
        <div key={i} className="bar-col" title={format(v)}>
          <div className="bar" style={{ height: `${h(v)}%`, background: color }} />
          <span>{i === days.length - 1 ? 'Today' : `-${days.length - 1 - i}d`}</span>
        </div>
      ))}
    </div>
  );
}
