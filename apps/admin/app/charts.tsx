"use client";

export function LineChart({
  data,
  height = 160,
  color = "#4f7cff",
}: {
  data: Array<{ label: string; value: number }>;
  height?: number;
  color?: string;
}) {
  const w = 560;
  const h = height;
  const pad = 28;
  const max = Math.max(1, ...data.map((d) => d.value));
  const pts = data.map((d, i) => ({
    x: pad + (i * (w - pad * 2)) / Math.max(1, data.length - 1),
    y: h - pad - ((d.value / max) * (h - pad * 2)),
    ...d,
  }));
  const path = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="trend chart" style={{ width: "100%" }}>
      {[0, 0.5, 1].map((f) => (
        <line key={f} x1={pad} x2={w - pad} y1={h - pad - f * (h - pad * 2)} y2={h - pad - f * (h - pad * 2)} stroke="#23273a" />
      ))}
      <path d={path} fill="none" stroke={color} strokeWidth={2.5} />
      {pts.map((p) => (
        <g key={p.label}>
          <circle cx={p.x} cy={p.y} r={3.5} fill={color} />
          <text x={p.x} y={h - 8} fontSize={9} fill="#8b93ad" textAnchor="middle">{p.label}</text>
          <text x={p.x} y={p.y - 8} fontSize={10} fill="#cfd6ea" textAnchor="middle">{p.value}</text>
        </g>
      ))}
    </svg>
  );
}

export function BarChart({
  data,
  color = "#37d67a",
  height = 150,
}: {
  data: Array<{ label: string; value: number }>;
  color?: string;
  height?: number;
}) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height }}>
      {data.map((d) => (
        <div key={d.label} style={{ flex: 1, textAlign: "center" }} title={`${d.label}: ${d.value}`}>
          <div style={{ fontSize: 11, color: "#cfd6ea", marginBottom: 3 }}>{d.value}</div>
          <div
            style={{
              height: `${(d.value / max) * (height - 40)}px`,
              background: color,
              borderRadius: 4,
              minHeight: 3,
            }}
          />
          <div style={{ fontSize: 10, color: "#8b93ad", marginTop: 4 }}>{d.label}</div>
        </div>
      ))}
    </div>
  );
}

export function Donut({ segments, size = 140 }: { segments: Array<{ label: string; value: number; color: string }>; size?: number }) {
  const total = Math.max(1, segments.reduce((a, s) => a + s.value, 0));
  const r = size / 2 - 12;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label="donut chart">
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
          {segments.map((s) => {
            const len = (s.value / total) * c;
            const el = (
              <circle
                key={s.label}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth={16}
                strokeDasharray={`${len} ${c - len}`}
                strokeDashoffset={-offset}
              />
            );
            offset += len;
            return el;
          })}
        </g>
      </svg>
      <div style={{ fontSize: 13 }}>
        {segments.map((s) => (
          <div key={s.label} style={{ marginBottom: 4 }}>
            <span style={{ display: "inline-block", width: 10, height: 10, background: s.color, marginRight: 6, borderRadius: 2 }} />
            {s.label}: <b>{s.value}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Kpi({ title, value, hint, tone }: { title: string; value: string | number; hint?: string; tone?: "ok" | "warn" | "err" }) {
  const color = tone === "err" ? "#ff6b6b" : tone === "warn" ? "#ffb84d" : tone === "ok" ? "#57d97a" : "#e6e8ef";
  return (
    <div className="card">
      <div style={{ fontSize: 12, color: "#8b93ad", letterSpacing: 0.4 }}>{title}</div>
      <div style={{ fontSize: 30, fontWeight: 700, color }}>{value}</div>
      {hint && <div style={{ fontSize: 11, color: "#8b93ad" }}>{hint}</div>}
    </div>
  );
}
