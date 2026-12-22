"use client";

import type { WorkspaceReadResult } from "@repo/contracts";
import { ArrowDown } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

const formatNumber = new Intl.NumberFormat();
const labels = { projects: "Projects", tasks: "Tasks", notes: "Notes", reminders: "Reminders", habits: "Habits", operations: "Operations" };
const displayStatus = (value: string) => value === "pending_far" ? "In the future" : value.replaceAll("_", " ");

const tooltipStyle = {
  backgroundColor: "var(--card)",
  border: "1px solid var(--border)",
  borderRadius: "6px",
  fontSize: "11px",
  color: "var(--foreground)",
  padding: "6px 8px",
};

export function WorkspaceReadView({ result }: { result: WorkspaceReadResult }) {
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: result.timezone });
  // "Your workspace" is the default and says nothing; only a narrower scope or a date range is worth a line.
  const caption = [
    result.scopeLabel === "Your workspace" ? null : result.scopeLabel,
    result.query.from || result.query.through ? `${result.query.from ?? "Any date"} to ${result.query.through ?? "Any date"}` : null,
  ].filter(Boolean).join(" · ");
  return (
    <section aria-label="Verified workspace results" className="min-w-0 space-y-3 text-sm leading-relaxed">
      {caption ? <p className="text-[11px] text-muted-foreground">{caption}</p> : null}
      {result.sections.map(({ entity, total, rows, groups, hasMore }) => {
        const dateLabel = entity === "reminders" ? "Reminder" : entity !== "tasks" || result.query.dateField === "created" ? "Created"
          : result.query.dateField === "completed" ? "Completed" : "Due";
        const nonZeroGroups = groups.filter((group) => group.count > 0);
        return (
          <section key={entity} className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">
              {labels[entity]} <span className="mono-tabular font-normal text-muted-foreground">· {formatNumber.format(total)}</span>
            </h3>
            {entity === "reminders" && !result.query.status ? <p className="text-[11px] text-muted-foreground">Active reminders owned by you</p> : null}
            {total === 0 ? <p className="text-xs text-muted-foreground">No matching records.</p> : null}
            {groups.length > 0 ? (
              <div className="space-y-2">
                {nonZeroGroups.length >= 2 ? (
                  <div className="w-full min-w-0" style={{ height: Math.max(120, groups.length * 30 + 20) }} aria-hidden="true">
                    <ResponsiveContainer width="100%" height="100%" minWidth={180} minHeight={110}>
                      <BarChart data={groups} layout="vertical" margin={{ top: 2, right: 14, left: 4, bottom: 2 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" horizontal={false} />
                        <XAxis type="number" allowDecimals={false} tick={{ fontSize: 10, fill: "var(--muted-foreground)" }} axisLine={{ stroke: "var(--border)" }} tickLine={false} />
                        <YAxis type="category" dataKey="label" width={92} tick={{ fontSize: 10, fill: "var(--foreground)" }} axisLine={false} tickLine={false} />
                        <Tooltip contentStyle={tooltipStyle} formatter={(value) => [formatNumber.format(Number(value ?? 0)), "Count"]} />
                        <Bar dataKey="count" fill="var(--accent-collab)" radius={[0, 4, 4, 0]} maxBarSize={16} isAnimationActive={false} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                ) : null}
                <dl className="divide-y divide-border/70">
                  {groups.map(({ key, label, count }) => (
                    <div key={key} className="flex items-center justify-between gap-3 py-1.5 text-xs">
                      <dt className="min-w-0 break-words text-foreground">{label}</dt>
                      <dd className="mono-tabular shrink-0 font-medium text-foreground">{formatNumber.format(count)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : null}
            {rows.length && result.mode === "flow" ? (
              <ul className="divide-y divide-border/70">
                {rows.map(({ key, title, project, target, status, at, reminderCount }) => (
                  <li key={key} className="space-y-1 py-2 text-xs">
                    {project ? <><p className="text-muted-foreground">{project}</p><ArrowDown className="size-3 text-muted-foreground" aria-hidden="true" /></> : null}
                    <p className="break-words font-medium">{target ? `${target === "task" ? "Task" : "Note"} · ` : ""}{title}</p>
                    {at != null ? <p className="text-muted-foreground">{dateLabel} · {date.format(at)}</p>
                      : status ? <p className="text-muted-foreground capitalize">{displayStatus(status)}</p> : null}
                    {reminderCount != null ? <p className="text-muted-foreground">{formatNumber.format(reminderCount)} active {reminderCount === 1 ? "reminder" : "reminders"}</p> : null}
                  </li>
                ))}
              </ul>
            ) : rows.length ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="border-b border-border text-muted-foreground">
                    <tr><th scope="col" className="py-1.5 pr-3 font-medium">{entity === "reminders" ? "Reminds you about" : "Name"}</th>
                      <th scope="col" className="py-1.5 font-medium">Details</th></tr>
                  </thead>
                  <tbody>
                    {rows.map(({ key, title, project, target, status, at, reminderCount }) => (
                      <tr key={key} className="border-b border-border/70 align-top last:border-0">
                        <th scope="row" className="min-w-24 break-words py-1.5 pr-3 font-medium">
                          {title}{target ? <span className="block font-normal text-muted-foreground capitalize">{target}</span> : null}
                        </th>
                        <td className="min-w-20 break-words py-1.5 text-muted-foreground">
                          {entity !== "projects" && project ? <span className="block">{project}</span> : null}
                          {status ? <span className="block capitalize">{displayStatus(status)}</span> : null}
                          {at != null ? <time dateTime={new Date(at).toISOString()}>{dateLabel} · {date.format(at)}</time> : null}
                          {reminderCount != null ? <span className="block">{formatNumber.format(reminderCount)} active {reminderCount === 1 ? "reminder" : "reminders"}</span> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
            {hasMore ? <p className="text-xs text-muted-foreground">Showing part of the result. Ask Panda for the next page to see more.</p> : null}
          </section>
        );
      })}
    </section>
  );
}
