// A small chart from rows only: the component owns the scales, colors and labels, so a model can't
// get those wrong. Plain SVG on the app's tokens, so it follows light and dark.
import type { ChartInput } from "@/lib/gen-ui/schemas";

const W = 640;
const LABEL_W = 132;
const VALUE_W = 64;
// First series in the text color, the rest in greys that hold up on both themes.
const COLORS = ["var(--foreground)", "var(--muted-foreground)", "var(--chart-1)", "var(--chart-3)", "var(--chart-4)"];

function format(n: number, unit?: string) {
  const s = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n);
  if (!unit) return s;
  if (/^[$€£¥]$/.test(unit)) return unit + s;
  return unit === "%" ? s + "%" : `${s} ${unit}`;
}

/** Round tick values covering [min, max]. */
function ticks(min: number, max: number, count = 4) {
  if (min === max) max = min + 1;
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  // From the step at or below min to the first at or above max.
  for (let v = Math.floor(min / step) * step; ; v += step) {
    out.push(Number(v.toPrecision(12)));
    if (v >= max - step * 1e-9) return out;
  }
}

function clip(text: string, max: number) {
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

export function Chart({ input }: { input: ChartInput }) {
  const groups = [...new Set(input.rows.map((r) => r.group ?? ""))];
  const color = (g?: string) => COLORS[groups.indexOf(g ?? "") % COLORS.length];
  const label = input.title ?? `${input.kind} chart`;
  return (
    <figure className="not-prose my-4">
      {input.title && <figcaption className="mb-2 text-[15px] font-medium">{input.title}</figcaption>}
      {input.kind === "line" ? <Line input={input} color={color} label={label} /> : <Bars input={input} color={color} label={label} />}
      {groups.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted-foreground">
          {groups.map((g) => (
            <span key={g} className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-full" style={{ background: color(g) }} />
              {g || "Other"}
            </span>
          ))}
        </div>
      )}
    </figure>
  );
}

type Props = { input: ChartInput; color: (g?: string) => string; label: string };

/** Bars and dots: one row per value, labels on the left, values on the right. */
function Bars({ input, color, label }: Props) {
  const values = input.rows.map((r) => r.value);
  const dot = input.kind === "dot";
  // Dots compare values near each other, so their axis needn't start at zero.
  const lo = dot ? Math.min(...values) : Math.min(0, ...values);
  const hi = dot ? Math.max(...values) : Math.max(0, ...values);
  const t = ticks(lo, hi);
  const [min, max] = [t[0], t.at(-1)!];
  const x = (v: number) => LABEL_W + ((v - min) / (max - min || 1)) * (W - LABEL_W - VALUE_W);
  const ROW = 26;
  const top = 4;
  const h = top + input.rows.length * ROW + 20;
  return (
    <svg viewBox={`0 0 ${W} ${h}`} className="w-full overflow-visible text-[12px]" role="img" aria-label={label}>
      {t.map((v) => (
        <g key={v}>
          <line x1={x(v)} x2={x(v)} y1={top} y2={h - 20} className="stroke-border" />
          <text x={x(v)} y={h - 4} textAnchor="middle" className="fill-muted-foreground">
            {format(v, input.unit)}
          </text>
        </g>
      ))}
      {input.rows.map((r, i) => {
        const y = top + i * ROW;
        const mid = y + ROW / 2;
        return (
          <g key={i}>
            <title>{`${r.label}${r.group ? ` (${r.group})` : ""}: ${format(r.value, input.unit)}`}</title>
            <text x={LABEL_W - 10} y={mid} dy="0.35em" textAnchor="end" className="fill-foreground">
              {clip(r.label, 20)}
            </text>
            {dot ? (
              <>
                <line x1={LABEL_W} x2={W - VALUE_W} y1={mid} y2={mid} className="stroke-border" strokeDasharray="2 3" />
                <circle cx={x(r.value)} cy={mid} r={5} fill={color(r.group)} />
              </>
            ) : (
              <rect
                x={Math.min(x(0), x(r.value))}
                y={y + 5}
                width={Math.max(1, Math.abs(x(r.value) - x(0)))}
                height={ROW - 10}
                rx={3}
                fill={color(r.group)}
              />
            )}
            <text x={W - VALUE_W + 8} y={mid} dy="0.35em" className="fill-muted-foreground tabular-nums">
              {format(r.value, input.unit)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

/** A line per series over the labels, in the order they first appear. */
function Line({ input, color, label }: Props) {
  const labels = [...new Set(input.rows.map((r) => r.label))];
  const series = [...new Set(input.rows.map((r) => r.group ?? ""))];
  const t = ticks(Math.min(...input.rows.map((r) => r.value)), Math.max(...input.rows.map((r) => r.value)));
  const [min, max] = [t[0], t.at(-1)!];
  const H = 220;
  const left = 56;
  const bottom = 24;
  const x = (i: number) => left + (labels.length < 2 ? 0.5 : i / (labels.length - 1)) * (W - left - 12);
  const y = (v: number) => 8 + (1 - (v - min) / (max - min || 1)) * (H - bottom - 8);
  // Show at most about eight x labels.
  const every = Math.ceil(labels.length / 8);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible text-[12px]" role="img" aria-label={label}>
      {t.map((v) => (
        <g key={v}>
          <line x1={left} x2={W - 12} y1={y(v)} y2={y(v)} className="stroke-border" />
          <text x={left - 8} y={y(v)} dy="0.35em" textAnchor="end" className="fill-muted-foreground tabular-nums">
            {format(v, input.unit)}
          </text>
        </g>
      ))}
      {labels.map((l, i) =>
        i % every === 0 ? (
          <text key={i} x={x(i)} y={H - 6} textAnchor="middle" className="fill-muted-foreground">
            {clip(l, 12)}
          </text>
        ) : null,
      )}
      {series.map((s) => {
        const pts = input.rows
          .filter((r) => (r.group ?? "") === s)
          .map((r) => ({ ...r, i: labels.indexOf(r.label) }))
          .sort((a, b) => a.i - b.i);
        return (
          <g key={s}>
            <polyline
              points={pts.map((p) => `${x(p.i)},${y(p.value)}`).join(" ")}
              fill="none"
              stroke={color(s)}
              strokeWidth={2}
              strokeLinejoin="round"
            />
            {pts.map((p) => (
              <circle key={p.i} cx={x(p.i)} cy={y(p.value)} r={3} fill={color(s)}>
                <title>{`${p.label}${s ? ` (${s})` : ""}: ${format(p.value, input.unit)}`}</title>
              </circle>
            ))}
          </g>
        );
      })}
    </svg>
  );
}
