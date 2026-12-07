"use client";

import { useTheme } from "next-themes";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import type { AdminNudgeDailyPoint } from "@repo/contracts";
import {
  ChartContainer,
  ChartTooltip,
  type ChartConfig,
} from "@/components/ui/chart";

interface AdminNudgeChartsProps {
  dailySeries: AdminNudgeDailyPoint[];
  periodDays: 7 | 30;
}

const DAILY_NUDGE_CHART_CONFIG = {
  delivered: {
    label: "Delivered",
    color: "var(--accent-collab)",
  },
  clicked: {
    label: "Clicked",
    color: "var(--accent-done)",
  },
} satisfies ChartConfig;

interface ChartPoint extends AdminNudgeDailyPoint {
  shortLabel: string;
}

function NudgeChartTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload?: Array<{ payload?: ChartPoint }>;
}) {
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  if (!point) return null;

  const ctr =
    point.delivered > 0
      ? ((point.clicked / point.delivered) * 100).toFixed(1)
      : "0.0";

  return (
    <div className="min-w-[168px] space-y-1 rounded-md border border-border bg-popover px-2.5 py-2 text-xs text-popover-foreground">
      <div className="border-b border-border pb-1">
        <span className="mono-tabular font-medium text-foreground">
          {point.dateKey}
        </span>
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="size-2 rounded-[2px] bg-collab" />
          Delivered
        </span>
        <span className="mono-tabular font-semibold text-foreground">
          {point.delivered}
        </span>
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span className="size-2 rounded-[2px] bg-done" />
          Clicked
        </span>
        <span className="mono-tabular font-semibold text-foreground">
          {point.clicked}
        </span>
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border pt-1">
        <span className="text-muted-foreground">CTR</span>
        <span className="mono-tabular font-medium text-foreground">
          {ctr}%
        </span>
      </div>
      {point.failedExpired > 0 ? (
        <div className="flex items-center justify-between gap-3">
          <span className="text-muted-foreground">Expired push</span>
          <span className="mono-tabular text-muted-foreground">
            {point.failedExpired}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function AdminNudgeCharts({
  dailySeries,
  periodDays,
}: AdminNudgeChartsProps) {
  const { resolvedTheme } = useTheme();
  const themeKey = resolvedTheme ?? "light";

  const chartData: ChartPoint[] = dailySeries.map((point) => ({
    ...point,
    shortLabel: point.dateKey.slice(5),
  }));

  return (
    <section
      aria-label="Daily nudge sends versus clicks"
      className="rounded-md border border-border bg-card p-3.5"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold tracking-tight text-foreground">
            Daily Sends vs. Clicks ({periodDays}d)
          </h2>
          <p className="text-[11px] text-muted-foreground">
            Push-only deliveries and attributed opens across UTC days
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-[2px] bg-collab" />
            Delivered
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="size-2 rounded-[2px] bg-done" />
            Clicked
          </span>
        </div>
      </div>

      <ChartContainer
        key={`admin-nudge-chart-${periodDays}-${themeKey}`}
        config={DAILY_NUDGE_CHART_CONFIG}
        className="aspect-auto h-[220px] w-full"
      >
        <BarChart
          data={chartData}
          margin={{ top: 8, right: 10, left: -18, bottom: 0 }}
          barGap={2}
        >
          <CartesianGrid
            vertical={false}
            stroke="var(--border)"
            strokeDasharray="2 2"
          />
          <XAxis
            dataKey="shortLabel"
            tickLine={false}
            axisLine={false}
            interval="preserveStartEnd"
            minTickGap={16}
            tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
          />
          <YAxis
            allowDecimals={false}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 10, fill: "var(--muted-foreground)" }}
          />
          <ChartTooltip
            cursor={{ fill: "var(--muted)", opacity: 0.35 }}
            content={<NudgeChartTooltip />}
          />
          <Bar
            dataKey="delivered"
            fill="var(--accent-collab)"
            radius={[2, 2, 0, 0]}
            maxBarSize={22}
            isAnimationActive={false}
          />
          <Bar
            dataKey="clicked"
            fill="var(--accent-done)"
            radius={[2, 2, 0, 0]}
            maxBarSize={22}
            isAnimationActive={false}
          />
        </BarChart>
      </ChartContainer>
    </section>
  );
}
