"use client";

import type { WorkspaceAnalyticsResult } from "@repo/contracts";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

const shortDate = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", timeZone: "UTC" });
const formatDate = (date: string) => shortDate.format(new Date(`${date}T00:00:00Z`));
const numbers = new Intl.NumberFormat();

const STATUS_COLOR_MAP: Record<string, string> = {
  done: "var(--accent-done)",
  sent: "var(--accent-done)",
  in_progress: "var(--accent-collab)",
  scheduled: "var(--accent-collab)",
  snoozed: "var(--accent-reminder)",
  pending_far: "var(--accent-reminder)",
  medium: "var(--accent-reminder)",
  missed: "var(--accent-overdue)",
  high: "var(--accent-overdue)",
  cancelled: "var(--muted-foreground)",
  skipped: "var(--muted-foreground)",
  archived: "var(--muted-foreground)",
  todo: "var(--foreground)",
  open: "var(--foreground)",
  low: "var(--accent-collab)",
  none: "var(--muted-foreground)",
};

const PALETTE = [
  "var(--foreground)",
  "var(--accent-done)",
  "var(--accent-collab)",
  "var(--accent-reminder)",
  "var(--accent-overdue)",
  "var(--muted-foreground)",
];

function colorForPoint(id: string, index: number): string {
  return STATUS_COLOR_MAP[id] ?? PALETTE[index % PALETTE.length]!;
}

const tooltipStyle = {
  backgroundColor: "var(--card)",
  border: "1px solid var(--border)",
  borderRadius: "6px",
  fontSize: "11px",
  color: "var(--foreground)",
  padding: "6px 8px",
  boxShadow: "0 4px 12px rgba(0,0,0,0.08)",
};

export function WorkspaceAnalyticsCard({ result }: { result: WorkspaceAnalyticsResult }) {
  const plotByDay = result.points.every(({ id }) => /^\d{4}-\d{2}-\d{2}$/.test(id));
  const isEmpty = result.points.every(({ value }) => value === 0);
  const total = result.points.reduce((sum, point) => sum + point.value, 0);
  const hint = result.chartHint ?? (plotByDay ? "area" : result.points.length <= 5 ? "donut" : "kpi_bar");

  const chartData = result.points.map((point, index) => ({
    ...point,
    shortLabel: plotByDay ? formatDate(point.id) : point.label,
    fill: colorForPoint(point.id, index),
  }));

  const nonZeroSlices = chartData.filter((item) => item.value > 0);

  return (
    <article
      aria-label={result.title}
      data-testid="workspace-analytics-card"
      className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3 text-xs"
    >
      <header className="space-y-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold text-foreground">{result.title}</h3>
          {result.completionRatePercent !== undefined ? (
            <span className="mono-tabular rounded border border-done/35 bg-done/10 px-1.5 py-0.5 text-[10px] font-medium text-done">
              {result.completionRatePercent}% complete
            </span>
          ) : null}
        </div>
        <p className="text-[11px] text-muted-foreground">
          {result.scopeLabel}
          {result.period ? ` · ${formatDate(result.period.from)} – ${formatDate(result.period.through)}` : ""}
        </p>
        <p className="text-[11px] text-muted-foreground">{result.description}</p>
      </header>

      {isEmpty ? (
        <p className="rounded-md border border-dashed border-border bg-background px-2.5 py-3 text-center text-muted-foreground">
          No recorded activity in this scope yet.
        </p>
      ) : hint === "area" || plotByDay ? (
        <div className="h-44 w-full min-w-0" aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%" minWidth={180} minHeight={160}>
            <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -24, bottom: 0 }}>
              <defs>
                <linearGradient id={`areaFill-${result.title.replace(/\W+/g, "")}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="var(--accent-done)" stopOpacity={0.32} />
                  <stop offset="95%" stopColor="var(--accent-done)" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis
                dataKey="shortLabel"
                tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                axisLine={{ stroke: "var(--border)" }}
                tickLine={false}
                interval="preserveStartEnd"
              />
              <YAxis
                allowDecimals={false}
                tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ stroke: "var(--border)", strokeWidth: 1 }}
                contentStyle={tooltipStyle}
                formatter={(value) => [numbers.format(Number(value ?? 0)), "Count"]}
              />
              <Area
                type="monotone"
                dataKey="value"
                stroke="var(--accent-done)"
                strokeWidth={2}
                fill={`url(#areaFill-${result.title.replace(/\W+/g, "")})`}
                activeDot={{ r: 4, fill: "var(--accent-done)" }}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      ) : hint === "donut" ? (
        <div className="grid grid-cols-1 items-center gap-3 sm:grid-cols-[140px_1fr]">
          <div className="relative mx-auto h-36 w-36" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%" minWidth={120} minHeight={120}>
              <PieChart>
                <Pie
                  data={nonZeroSlices}
                  dataKey="value"
                  nameKey="label"
                  cx="50%"
                  cy="50%"
                  innerRadius={38}
                  outerRadius={60}
                  paddingAngle={2}
                  stroke="var(--card)"
                  strokeWidth={2}
                  isAnimationActive={false}
                >
                  {nonZeroSlices.map((entry) => (
                    <Cell key={entry.id} fill={entry.fill} />
                  ))}
                </Pie>
                <Tooltip
                  cursor={{ fill: "var(--muted)", fillOpacity: 0.35 }}
                  contentStyle={tooltipStyle}
                  formatter={(value) => [numbers.format(Number(value ?? 0)), "Count"]}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
              <span className="mono-tabular text-base font-semibold text-foreground">
                {numbers.format(total)}
              </span>
              <span className="text-[10px] text-muted-foreground">Total</span>
            </div>
          </div>
          <dl className="space-y-1.5">
            {chartData.map((point) => (
              <div key={point.id} className="flex items-center justify-between gap-2 text-[11px]">
                <dt className="flex min-w-0 items-center gap-1.5 text-foreground">
                  <span
                    className="inline-block size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: point.fill }}
                    aria-hidden="true"
                  />
                  <span className="truncate">{point.label}</span>
                </dt>
                <dd className="mono-tabular shrink-0 font-medium text-foreground">
                  {numbers.format(point.value)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ) : hint === "horizontal_bar" ? (
        <div className="w-full min-w-0" style={{ height: Math.max(140, chartData.length * 32 + 24) }} aria-hidden="true">
          <ResponsiveContainer width="100%" height="100%" minWidth={180} minHeight={130}>
            <BarChart data={chartData} layout="vertical" margin={{ top: 4, right: 16, left: 4, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
              <XAxis
                type="number"
                allowDecimals={false}
                tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                axisLine={{ stroke: "var(--border)" }}
                tickLine={false}
              />
              <YAxis
                type="category"
                dataKey="label"
                width={96}
                tick={{ fontSize: 10, fill: "var(--foreground)" }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip
                cursor={{ fill: "var(--muted)", fillOpacity: 0.35 }}
                contentStyle={tooltipStyle}
                formatter={(value) => [numbers.format(Number(value ?? 0)), "Count"]}
              />
              <Bar dataKey="value" radius={[0, 4, 4, 0]} maxBarSize={18} isAnimationActive={false}>
                {chartData.map((entry) => (
                  <Cell key={entry.id} fill={entry.fill} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div className="space-y-3">
          {hint === "kpi_bar" ? (
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {chartData.slice(0, 6).map((point) => (
                <div key={point.id} className="rounded-md border border-border bg-background px-2.5 py-2">
                  <p className="truncate text-[10px] text-muted-foreground">{point.label}</p>
                  <p className="mono-tabular mt-0.5 text-sm font-semibold text-foreground">
                    {numbers.format(point.value)}
                  </p>
                </div>
              ))}
            </div>
          ) : null}
          <div className="h-44 w-full min-w-0" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%" minWidth={180} minHeight={160}>
              <BarChart data={chartData} margin={{ top: 8, right: 8, left: -24, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="shortLabel"
                  tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                  axisLine={{ stroke: "var(--border)" }}
                  tickLine={false}
                  interval={0}
                  angle={chartData.length > 5 ? -20 : 0}
                  textAnchor={chartData.length > 5 ? "end" : "middle"}
                  height={chartData.length > 5 ? 42 : 24}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  cursor={{ fill: "var(--muted)", fillOpacity: 0.35 }}
                  contentStyle={tooltipStyle}
                  formatter={(value) => [numbers.format(Number(value ?? 0)), "Count"]}
                />
                <Bar dataKey="value" radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false}>
                  {chartData.map((entry) => (
                    <Cell key={entry.id} fill={entry.fill} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* Accessible data table */}
      {!isEmpty ? (
        <details className="rounded-md border border-border bg-background px-2.5 py-1.5">
          <summary className="cursor-pointer py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
            {plotByDay ? "Daily values" : "View exact values"}
          </summary>
          <table className="mt-1.5 w-full text-left text-[11px]">
            <thead>
              <tr className="text-muted-foreground">
                <th scope="col" className="pb-1 font-normal">{plotByDay ? "Date" : "Metric"}</th>
                <th scope="col" className="pb-1 text-right font-normal">Count</th>
              </tr>
            </thead>
            <tbody>
              {result.points.map(({ id, label, value }) => (
                <tr key={id} className="border-t border-border">
                  <th scope="row" className="py-1 font-normal text-foreground">
                    {plotByDay ? <time dateTime={id}>{formatDate(id)}</time> : label}
                  </th>
                  <td className="mono-tabular py-1 text-right font-medium text-foreground">
                    {numbers.format(value)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
    </article>
  );
}
