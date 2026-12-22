"use client";

import { useId, useState } from "react";
import type { StreamedVisualReport, VisualReportBlock, VisualReportResult, VisualTone } from "@repo/contracts";
import { ChevronDown } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { cn } from "@/lib/utils";

const TONE_STROKE: Record<VisualTone, string> = {
  neutral: "var(--foreground)",
  done: "var(--accent-done)",
  reminder: "var(--accent-reminder)",
  overdue: "var(--accent-overdue)",
  collab: "var(--accent-collab)",
};

const TONE_TEXT_CLASS: Record<VisualTone, string> = {
  neutral: "text-foreground",
  done: "text-done",
  reminder: "text-reminder",
  overdue: "text-overdue",
  collab: "text-collab",
};

const TONE_CALLOUT_CLASS: Record<VisualTone, string> = {
  neutral: "border-border",
  done: "border-done",
  reminder: "border-reminder",
  overdue: "border-overdue",
  collab: "border-collab",
};

const DONUT_PALETTE = [
  "var(--accent-done)",
  "var(--accent-collab)",
  "var(--accent-reminder)",
  "var(--accent-overdue)",
  "var(--foreground)",
  "var(--muted-foreground)",
];

const tooltipStyle = {
  backgroundColor: "var(--card)",
  border: "1px solid var(--border)",
  borderRadius: "6px",
  fontSize: "11px",
  color: "var(--foreground)",
  padding: "6px 8px",
  boxShadow: "0 4px 12px rgba(0,0,0,0.08)",
};

const numberFmt = new Intl.NumberFormat();

type LegacyChartBlock = Extract<VisualReportBlock, { type: "chart" }>;
type ModernChartBlock = Extract<VisualReportBlock, { type: "bar_chart" | "line_chart" | "area_chart" | "donut_chart" }>;

/** Maps Pillar 2 chart blocks onto the shared Recharts renderer. */
function toLegacyChart(block: ModernChartBlock): LegacyChartBlock & { yDomain: "auto" | "percent" } {
  const chartType: LegacyChartBlock["chartType"] = block.type === "line_chart" ? "line"
    : block.type === "area_chart" ? "area"
      : block.type === "donut_chart" ? "donut"
        : block.stacked ? "stacked_bar"
          : block.orientation === "horizontal" ? "horizontal_bar" : "bar";
  return {
    type: "chart",
    chartType,
    title: block.title,
    description: block.description,
    xKey: block.xKey,
    unit: block.unit,
    series: block.series,
    data: block.data,
    yDomain: block.yDomain,
  };
}

function ChartBlock({ block }: { block: LegacyChartBlock & { yDomain?: "auto" | "percent" } }) {
  const { chartType, title, description, xKey, series, data, unit } = block;
  const percent = block.yDomain === "percent";
  const yDomain: [number, number] | undefined = percent ? [0, 100] : undefined;
  const formatVal = (val: unknown) => {
    const n = Number(val ?? 0);
    const formatted = Number.isFinite(n) ? numberFmt.format(n) : String(val ?? "");
    return unit ? (unit === "%" ? `${formatted}%` : `${formatted} ${unit}`) : formatted;
  };

  const firstSeries = series[0]!;
  const donutTotal = data.reduce((sum, row) => sum + Number(row[firstSeries.key] ?? 0), 0);

  return (
    <section className="space-y-2">
      {title || description ? (
        <div className="space-y-0.5">
          {title ? <h4 className="text-xs font-semibold text-foreground">{title}</h4> : null}
          {description ? <p className="text-[11px] text-muted-foreground">{description}</p> : null}
        </div>
      ) : null}

      {chartType === "donut" ? (
        <div className="grid grid-cols-1 items-center gap-3 sm:grid-cols-[140px_1fr]">
          <div className="relative mx-auto h-36 w-36" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%" minWidth={120} minHeight={120}>
              <PieChart>
                <Pie
                  data={data}
                  dataKey={firstSeries.key}
                  nameKey={xKey}
                  cx="50%"
                  cy="50%"
                  innerRadius={38}
                  outerRadius={60}
                  paddingAngle={2}
                  stroke="var(--background)"
                  strokeWidth={2}
                  isAnimationActive={false}
                >
                  {data.map((entry, idx) => (
                    <Cell key={`${String(entry[xKey])}-${idx}`} fill={DONUT_PALETTE[idx % DONUT_PALETTE.length]!} />
                  ))}
                </Pie>
                <Tooltip contentStyle={tooltipStyle} formatter={(value) => [formatVal(value), firstSeries.label]} />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="mono-tabular text-sm font-semibold text-foreground">
                {numberFmt.format(donutTotal)}
              </span>
              {unit ? <span className="text-[10px] text-muted-foreground">{unit}</span> : null}
            </div>
          </div>
          <dl className="space-y-1.5">
            {data.map((entry, idx) => (
              <div key={`${String(entry[xKey])}-${idx}`} className="flex items-center justify-between gap-2 text-[11px]">
                <dt className="flex min-w-0 items-center gap-1.5 text-foreground">
                  <span
                    className="inline-block size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: DONUT_PALETTE[idx % DONUT_PALETTE.length]! }}
                    aria-hidden="true"
                  />
                  <span className="truncate">{String(entry[xKey] ?? "")}</span>
                </dt>
                <dd className="mono-tabular shrink-0 font-medium text-foreground">
                  {formatVal(entry[firstSeries.key])}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : chartType === "horizontal_bar" ? (
        <div className="w-full min-w-0" style={{ height: Math.max(140, data.length * 32 + 28) }} aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%" minWidth={180} minHeight={130}>
            <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, left: 4, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
              <XAxis type="number" allowDecimals={false} domain={yDomain} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={{ stroke: "var(--border)" }} tickLine={false} />
              <YAxis type="category" dataKey={xKey} width={96} tick={{ fontSize: 10, fill: "var(--foreground)" }} axisLine={false} tickLine={false} />
              <Tooltip
                cursor={{ fill: "var(--muted)", fillOpacity: 0.35 }}
                contentStyle={tooltipStyle}
                formatter={(value, name) => [formatVal(value), String(name)]}
              />
              {series.length > 1 ? <Legend wrapperStyle={{ fontSize: "10px" }} /> : null}
              {series.map((s) => (
                <Bar key={s.key} dataKey={s.key} name={s.label} fill={TONE_STROKE[s.tone]} radius={[0, 4, 4, 0]} maxBarSize={18} isAnimationActive={false} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : chartType === "line" ? (
        <div className="h-48 w-full min-w-0" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%" minWidth={180} minHeight={160}>
            <LineChart data={data} margin={{ top: 8, right: 10, left: -20, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey={xKey} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={{ stroke: "var(--border)" }} tickLine={false} />
              <YAxis allowDecimals={false} domain={yDomain} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
              <Tooltip
                cursor={{ fill: "var(--muted)", fillOpacity: 0.35 }}
                contentStyle={tooltipStyle}
                formatter={(value, name) => [formatVal(value), String(name)]}
              />
              {series.length > 1 ? <Legend wrapperStyle={{ fontSize: "10px" }} /> : null}
              {series.map((s) => (
                <Line
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={TONE_STROKE[s.tone]}
                  strokeWidth={2}
                  dot={{ r: 2.5 }}
                  activeDot={{ r: 4 }}
                  connectNulls
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : chartType === "area" ? (
        <div className="h-48 w-full min-w-0" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%" minWidth={180} minHeight={160}>
            <AreaChart data={data} margin={{ top: 8, right: 10, left: -20, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey={xKey} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={{ stroke: "var(--border)" }} tickLine={false} />
              <YAxis allowDecimals={false} domain={yDomain} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
              <Tooltip
                cursor={{ fill: "var(--muted)", fillOpacity: 0.35 }}
                contentStyle={tooltipStyle}
                formatter={(value, name) => [formatVal(value), String(name)]}
              />
              {series.length > 1 ? <Legend wrapperStyle={{ fontSize: "10px" }} /> : null}
              {series.map((s) => (
                <Area
                  key={s.key}
                  type="monotone"
                  dataKey={s.key}
                  name={s.label}
                  stroke={TONE_STROKE[s.tone]}
                  fill={TONE_STROKE[s.tone]}
                  fillOpacity={0.18}
                  strokeWidth={2}
                  isAnimationActive={false}
                />
              ))}
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="h-48 w-full min-w-0" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%" minWidth={180} minHeight={160}>
            <BarChart data={data} margin={{ top: 8, right: 10, left: -20, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis dataKey={xKey} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={{ stroke: "var(--border)" }} tickLine={false} />
              <YAxis allowDecimals={false} domain={yDomain} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
              <Tooltip
                cursor={{ fill: "var(--muted)", fillOpacity: 0.35 }}
                contentStyle={tooltipStyle}
                formatter={(value, name) => [formatVal(value), String(name)]}
              />
              {series.length > 1 ? <Legend wrapperStyle={{ fontSize: "10px" }} /> : null}
              {series.map((s) => (
                <Bar
                  key={s.key}
                  dataKey={s.key}
                  name={s.label}
                  stackId={chartType === "stacked_bar" ? "stack" : undefined}
                  fill={TONE_STROKE[s.tone]}
                  radius={chartType === "stacked_bar" ? [0, 0, 0, 0] : [4, 4, 0, 0]}
                  maxBarSize={28}
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}

type LeaderboardBlock = Extract<VisualReportBlock, { type: "leaderboard" }>;
type LeaderboardRow = LeaderboardBlock["rows"][number];

function Sparkline({ points, tone }: { points: LeaderboardRow["trend"]; tone: VisualTone }) {
  const values = points.map((point) => point.value).filter((value): value is number => value !== null);
  if (values.length < 2) return null;
  const max = Math.max(...values, 1);
  const width = 160;
  const height = 32;
  const step = width / Math.max(points.length - 1, 1);
  const segments: string[] = [];
  let pen = "M";
  points.forEach((point, index) => {
    if (point.value === null) {
      pen = "M";
      return;
    }
    segments.push(`${pen}${(index * step).toFixed(1)},${(height - 2 - (point.value / max) * (height - 4)).toFixed(1)}`);
    pen = "L";
  });
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="h-8 w-full" role="img" aria-label="Monthly trend">
      <path d={segments.join(" ")} fill="none" stroke={TONE_STROKE[tone]} strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function LeaderboardRowItem({ row, rank, unit, defaultOpen }: { row: LeaderboardRow; rank: number; unit?: string; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const detailId = useId();
  const pct = Math.max(0, Math.min(100, (row.value / row.max) * 100));
  const hasDetail = row.stats.length > 0 || row.trend.length > 1;
  const display = row.displayValue ?? `${numberFmt.format(row.value)}${unit ?? ""}`;
  return (
    <li>
      <button
        type="button"
        className="-mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:hover:bg-transparent"
        aria-expanded={hasDetail ? open : undefined}
        aria-controls={hasDetail ? detailId : undefined}
        disabled={!hasDetail}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="mono-tabular w-5 shrink-0 text-right text-[10px] text-muted-foreground">{rank}</span>
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate text-[11px] font-medium text-foreground">{row.label}</span>
            <span className={cn("mono-tabular shrink-0 text-[11px] font-semibold", TONE_TEXT_CLASS[row.tone])}>{display}</span>
          </span>
          <span className="block h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
            <span className="block h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: TONE_STROKE[row.tone] }} />
          </span>
          {row.badges.length > 0 ? (
            <span className="flex flex-wrap gap-1">
              {row.badges.map((badge) => (
                <span key={badge} className="rounded border border-border px-1 text-[9px] text-muted-foreground">{badge}</span>
              ))}
            </span>
          ) : null}
        </span>
        {hasDetail ? (
          <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden="true" />
        ) : null}
      </button>
      {hasDetail && open ? (
        <div id={detailId} className="space-y-1.5 pt-1 pb-2 pl-7">
          {row.stats.length > 0 ? (
            <dl className="grid grid-cols-3 gap-1.5">
              {row.stats.map((stat) => (
                <div key={stat.label} className="min-w-0">
                  <dt className="truncate text-[9px] text-muted-foreground">{stat.label}</dt>
                  <dd className="mono-tabular truncate text-[11px] font-medium text-foreground">{stat.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {row.trend.length > 1 ? (
            <div className="space-y-0.5">
              <Sparkline points={row.trend} tone={row.tone} />
              <div className="flex justify-between text-[9px] text-muted-foreground">
                <span>{row.trend[0]?.label}</span>
                <span>{row.trend.at(-1)?.label}</span>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

const LEADERBOARD_PREVIEW = 8;

function LeaderboardBlockView({ block }: { block: LeaderboardBlock }) {
  const [expanded, setExpanded] = useState(false);
  const rows = expanded ? block.rows : block.rows.slice(0, LEADERBOARD_PREVIEW);
  return (
    <section className="space-y-2" aria-label={block.title ?? block.metricLabel}>
      <div className="flex items-baseline justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          {block.title ? <h4 className="text-xs font-semibold text-foreground">{block.title}</h4> : null}
          {block.description ? <p className="text-[11px] text-muted-foreground">{block.description}</p> : null}
        </div>
        <span className="shrink-0 text-[10px] text-muted-foreground">{block.metricLabel}</span>
      </div>
      <ol className="space-y-1" data-reveal>
        {rows.map((row, index) => (
          <LeaderboardRowItem key={`${row.label}-${index}`} row={row} rank={index + 1} unit={block.unit} defaultOpen={false} />
        ))}
      </ol>
      {block.rows.length > LEADERBOARD_PREVIEW ? (
        <button
          type="button"
          className="rounded px-1 py-1 text-[11px] font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "Show fewer" : `Show all ${block.rows.length}`}
        </button>
      ) : null}
    </section>
  );
}

function ComparisonTableBlockView({ block }: { block: Extract<VisualReportBlock, { type: "comparison_table" }> }) {
  return (
    <section className="space-y-1.5">
      {block.title ? <h4 className="text-xs font-semibold text-foreground">{block.title}</h4> : null}
      {block.description ? <p className="text-[11px] text-muted-foreground">{block.description}</p> : null}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[11px]">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="py-1 pr-2 font-medium">Metric</th>
              {block.subjects.map((subject) => (
                <th key={subject.key} scope="col" className="py-1 pl-2 text-right font-medium">{subject.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.metrics.map((metric) => {
              const numeric = block.subjects.map(({ key }) => metric.values[key]).filter((value): value is number => typeof value === "number");
              const best = metric.higherIsBetter === undefined || numeric.length < 2 ? null
                : metric.higherIsBetter ? Math.max(...numeric) : Math.min(...numeric);
              return (
                <tr key={metric.label} className="border-b border-border/60 last:border-0">
                  <th scope="row" className="py-1 pr-2 font-normal text-foreground">{metric.label}</th>
                  {block.subjects.map((subject) => {
                    const value = metric.values[subject.key];
                    const winner = best !== null && value === best;
                    return (
                      <td key={subject.key} className={cn("mono-tabular py-1 pl-2 text-right text-foreground", winner && "font-semibold text-done")}>
                        {value === undefined ? "—" : `${typeof value === "number" ? numberFmt.format(value) : value}${metric.unit && typeof value === "number" ? metric.unit : ""}`}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function KpiItems({ items, columns }: { items: ReadonlyArray<{ label: string; value: string; detail?: string; tone: VisualTone; delta?: string }>; columns: string }) {
  return (
    <div className={cn("grid gap-x-4 gap-y-2.5", columns)}>
      {items.map((item, idx) => (
        <div key={`${item.label}-${idx}`} className="min-w-0">
          <p className="truncate text-[10px] text-muted-foreground">{item.label}</p>
          <p className={cn("mono-tabular mt-0.5 truncate text-lg leading-tight font-semibold", TONE_TEXT_CLASS[item.tone])}>{item.value}</p>
          {item.delta ? <p className="mono-tabular text-[10px] text-muted-foreground">{item.delta}</p> : null}
          {item.detail ? <p className="mt-0.5 truncate text-[10px] text-muted-foreground" title={item.detail}>{item.detail}</p> : null}
        </div>
      ))}
    </div>
  );
}

function renderReportBlock(block: VisualReportBlock) {
  if (block.type === "kpi_grid") {
    return (
      <div
        className={cn(
          "grid gap-x-4 gap-y-2.5",
          block.items.length === 1
            ? "grid-cols-1"
            : block.items.length === 2
              ? "grid-cols-2"
              : "grid-cols-2 sm:grid-cols-3"
        )}
      >
        {block.items.map((item, idx) => (
          <div
            key={`${item.label}-${idx}`}
            className="min-w-0"
          >
            <p className="truncate text-[10px] text-muted-foreground">{item.label}</p>
            <p className={cn("mono-tabular mt-0.5 text-lg leading-tight font-semibold", TONE_TEXT_CLASS[item.tone])}>
              {item.value}
            </p>
            {item.detail ? (
              <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{item.detail}</p>
            ) : null}
          </div>
        ))}
      </div>
    );
  }

  if (block.type === "chart") {
    return <ChartBlock block={block} />;
  }

  if (block.type === "kpi_strip") {
    return (
      <KpiItems
        items={block.items}
        columns={block.items.length === 1 ? "grid-cols-1" : block.items.length === 3 ? "grid-cols-3" : "grid-cols-2"}
      />
    );
  }

  if (block.type === "bar_chart" || block.type === "line_chart" || block.type === "area_chart" || block.type === "donut_chart") {
    return <ChartBlock block={toLegacyChart(block)} />;
  }

  if (block.type === "leaderboard") {
    return <LeaderboardBlockView block={block} />;
  }

  if (block.type === "comparison_table") {
    return <ComparisonTableBlockView block={block} />;
  }

  if (block.type === "progress_list") {
    return (
      <section className="space-y-2">
        {block.title ? <h4 className="text-xs font-semibold text-foreground">{block.title}</h4> : null}
        <dl className="space-y-2">
          {block.items.map((item, idx) => {
            const pct = Math.max(0, Math.min(100, (item.value / item.max) * 100));
            return (
              <div key={`${item.label}-${idx}`} className="space-y-1">
                <div className="flex items-baseline justify-between gap-2 text-[11px]">
                  <dt className="min-w-0 truncate font-medium text-foreground">{item.label}</dt>
                  <dd className={cn("mono-tabular shrink-0 font-medium", TONE_TEXT_CLASS[item.tone])}>
                    {item.displayValue ?? `${Math.round(pct)}%`}
                  </dd>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${pct}%`, backgroundColor: TONE_STROKE[item.tone] }}
                  />
                </div>
                {item.sublabel ? (
                  <p className="text-[10px] text-muted-foreground">{item.sublabel}</p>
                ) : null}
              </div>
            );
          })}
        </dl>
      </section>
    );
  }

  if (block.type === "table") {
    return (
      <section className="space-y-1.5">
        {block.title ? <h4 className="text-xs font-semibold text-foreground">{block.title}</h4> : null}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-[11px]">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                {block.columns.map((col) => (
                  <th
                    key={col.key}
                    scope="col"
                    className={cn("py-1 pr-2 font-medium", col.align === "right" && "pr-0 pl-2 text-right")}
                  >
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIdx) => (
                <tr key={rowIdx} className="border-b border-border/60 last:border-0">
                  {block.columns.map((col) => (
                    <td
                      key={col.key}
                      className={cn(
                        "py-1 pr-2 text-foreground",
                        col.align === "right" && "mono-tabular pr-0 pl-2 text-right"
                      )}
                    >
                      {row[col.key] !== undefined ? String(row[col.key]) : "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  }

  return (
    <div
      className={cn("space-y-0.5 border-l-2 py-0.5 pl-3 text-xs", TONE_CALLOUT_CLASS[block.tone])}
    >
      {block.title ? <p className="font-semibold">{block.title}</p> : null}
      <p className="leading-relaxed text-foreground/90">{block.body}</p>
    </div>
  );
}

/** Draws a visual inline with the reply; while it streams, finished blocks and rows appear as they arrive. */
export function VisualReportCard({ report }: { report: VisualReportResult | StreamedVisualReport }) {
  const streaming = "status" in report && report.status === "streaming";
  return (
    <article
      aria-label={report.title}
      aria-busy={streaming || undefined}
      data-testid="visual-report-card"
      className="min-w-0 space-y-3 text-xs [overflow-wrap:anywhere]"
    >
      <header className="space-y-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-[13px] font-semibold text-foreground">{report.title}</h3>
          {report.scopeLabel ? (
            <span className="text-[11px] text-muted-foreground">
              {report.scopeLabel}
            </span>
          ) : null}
        </div>
        {report.subtitle ? (
          <p className="text-[11px] text-muted-foreground">{report.subtitle}</p>
        ) : null}
      </header>

      <div className="space-y-4">
        {report.blocks.map((block, blockIndex) => (
          <div key={`${block.type}-${blockIndex}`} data-reveal>{renderReportBlock(block)}</div>
        ))}
        {streaming ? (
          <div role="status" aria-label="Drawing the rest" className={cn("panda-shimmer rounded-md", report.blocks.length === 0 ? "h-28" : "h-3 w-2/3")} />
        ) : null}
      </div>
    </article>
  );
}
