"use client";

import type { VisualReportBlock, VisualReportResult, VisualTone } from "@repo/contracts";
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
  neutral: "border-border bg-background text-foreground",
  done: "border-done/35 bg-done/10 text-foreground",
  reminder: "border-reminder/35 bg-reminder/10 text-foreground",
  overdue: "border-overdue/35 bg-overdue/10 text-foreground",
  collab: "border-collab/35 bg-collab/10 text-foreground",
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

function ChartBlock({ block }: { block: Extract<VisualReportBlock, { type: "chart" }> }) {
  const { chartType, title, description, xKey, series, data, unit } = block;
  const formatVal = (val: unknown) => {
    const n = Number(val ?? 0);
    const formatted = Number.isFinite(n) ? numberFmt.format(n) : String(val ?? "");
    return unit ? `${formatted} ${unit}` : formatted;
  };

  const firstSeries = series[0]!;
  const donutTotal = data.reduce((sum, row) => sum + Number(row[firstSeries.key] ?? 0), 0);

  return (
    <section className="space-y-2 rounded-md border border-border bg-background p-2.5">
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
              <XAxis type="number" allowDecimals={false} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={{ stroke: "var(--border)" }} tickLine={false} />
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
              <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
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
              <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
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
              <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={false} tickLine={false} />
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

export function VisualReportCard({ report }: { report: VisualReportResult }) {
  return (
    <article
      aria-label={report.title}
      data-testid="visual-report-card"
      className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3 text-xs [overflow-wrap:anywhere]"
    >
      <header className="space-y-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold text-foreground">{report.title}</h3>
          {report.scopeLabel ? (
            <span className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {report.scopeLabel}
            </span>
          ) : null}
        </div>
        {report.subtitle ? (
          <p className="text-[11px] text-muted-foreground">{report.subtitle}</p>
        ) : null}
      </header>

      <div className="space-y-2.5">
        {report.blocks.map((block, blockIndex) => {
          if (block.type === "kpi_grid") {
            return (
              <div
                key={`kpi-${blockIndex}`}
                className={cn(
                  "grid gap-1.5",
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
                    className="rounded-md border border-border bg-background px-2.5 py-2"
                  >
                    <p className="truncate text-[10px] text-muted-foreground">{item.label}</p>
                    <p className={cn("mono-tabular mt-0.5 text-sm font-semibold", TONE_TEXT_CLASS[item.tone])}>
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
            return <ChartBlock key={`chart-${blockIndex}`} block={block} />;
          }

          if (block.type === "progress_list") {
            return (
              <section key={`prog-${blockIndex}`} className="space-y-2 rounded-md border border-border bg-background p-2.5">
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
              <section key={`tbl-${blockIndex}`} className="space-y-1.5 rounded-md border border-border bg-background p-2.5">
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
              key={`callout-${blockIndex}`}
              className={cn("space-y-0.5 rounded-md border px-2.5 py-2 text-[11px]", TONE_CALLOUT_CLASS[block.tone])}
            >
              {block.title ? <p className="font-semibold">{block.title}</p> : null}
              <p className="leading-relaxed text-foreground/90">{block.body}</p>
            </div>
          );
        })}
      </div>
    </article>
  );
}
