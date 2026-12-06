import { sql, type SQL } from "drizzle-orm";
import type { WorkspaceReadInput, WorkspaceReadResult } from "@repo/contracts";
import { addDaysToDateKey, getLocalDateKey } from "@repo/core/domain/habit-analytics";
import type { AppDatabase } from "@repo/db";
import { AgentNotFoundError, AgentValidationError } from "../../../domain/errors/agent-errors";
import { localDayStart } from "./workspace-analytics";

type Entity = WorkspaceReadInput["entities"][number];
type Section = WorkspaceReadResult["sections"][number];

const taskStatuses = new Set(["todo", "in_progress", "done", "archived"]);
const reminderStatuses = new Set(["pending_far", "scheduled", "snoozed", "sent", "cancelled"]);
const activeReminders = sql`r.status in ('pending_far', 'scheduled', 'snoozed')`;

function inventoryQuery(
  entity: Entity,
  userId: string,
  input: WorkspaceReadInput,
  whereProject: (id: SQL) => SQL,
  personal: (id: SQL, owner: SQL) => SQL,
): SQL {
  const { status, includeArchived, target } = input;
  const showArchived = includeArchived || status === "archived";
  const hasDateFilter = Boolean(input.from || input.through);
  switch (entity) {
    case "projects":
      return sql`select id, name as title, role as status, id as project_id, name as project,
        null as target, ${hasDateFilter ? sql`created_at` : sql`null`} as at
        from scoped_projects ${status === "archived" ? sql`where is_archived = 1` : sql``}`;
    case "tasks": {
      const statusFilter = status === "open" || input.schedule ? sql`t.status in ('todo','in_progress')`
        : status && taskStatuses.has(status) ? sql`t.status = ${status}`
        : showArchived ? sql`1` : sql`t.status != 'archived'`;
      return sql`select t.id, t.title, t.status, t.project_id, p.name as project, null as target,
        ${input.dateField === "created" ? sql`t.created_at` : input.dateField === "completed" ? sql`t.completed_at` : sql`t.due_at`} as at
        from tasks t left join scoped_projects p on p.id = t.project_id
        where (${personal(sql`t.project_id`, sql`t.user_id`)} or ${whereProject(sql`p.id`)}) and ${statusFilter}`;
    }
    case "notes":
      return sql`select n.id, n.title, null as status, n.project_id, p.name as project, null as target, ${hasDateFilter ? sql`n.created_at` : sql`null`} as at
        from notes n left join scoped_projects p on p.id = n.project_id
        where ${personal(sql`n.project_id`, sql`n.user_id`)} or ${whereProject(sql`p.id`)}`;
    case "reminders": {
      const projectId = sql`coalesce(t.project_id, n.project_id)`;
      const targetOwner = sql`coalesce(t.user_id, n.user_id)`;
      const statusFilter = status === "all" ? sql`1` : status && reminderStatuses.has(status) ? sql`r.status = ${status}` : activeReminders;
      const targetFilter = target === "task" ? sql`t.id is not null` : target === "note" ? sql`n.id is not null` : sql`1`;
      const projectSource = input.scope === "workspace" && !input.projectName ? sql`member_projects` : sql`scoped_projects`;
      return sql`select r.id, coalesce(t.title,n.title) as title, r.status, ${projectId} as project_id,
        p.name as project, case when t.id is not null then 'task' else 'note' end as target, r.remind_at as at
        from reminders r left join tasks t on r.task_id = t.id left join notes n on r.note_id = n.id
        left join ${projectSource} p on p.id = ${projectId}
        where r.user_id = ${userId} and ${statusFilter} and ${targetFilter}
          and (${personal(projectId, targetOwner)} or ${whereProject(sql`p.id`)})`;
    }
    case "habits":
      return sql`select h.id, h.title, h.cadence_type as status, p.id as project_id, p.name as project,
        null as target, ${hasDateFilter ? sql`h.created_at` : sql`null`} as at
        from habits h left join scoped_projects p on p.id = h.linked_project_id
        where h.user_id = ${userId}
          and (${personal(sql`h.linked_project_id`, sql`h.user_id`)} or ${whereProject(sql`p.id`)}
            or ${input.scope === "workspace" && !input.projectName ? sql`1` : sql`0`})
          and ${status === "archived" ? sql`h.is_archived = 1` : showArchived ? sql`1` : sql`h.is_archived = 0`}`;
    case "operations": {
      const directlyShared = sql`exists (select 1 from operation_members member where member.operation_id = o.id and member.user_id = ${userId})`;
      const authorized = sql`(o.owner_id = ${userId} or ${directlyShared} or (o.share_with_project = 1 and p.id is not null))`;
      const directlyAccessible = input.scope === "workspace" && !input.projectName
        ? sql`(o.owner_id = ${userId} or ${directlyShared})` : sql`0`;
      return sql`select o.id, o.title, o.visibility as status, p.id as project_id, p.name as project,
        null as target, ${hasDateFilter ? sql`o.created_at` : sql`null`} as at from operations o left join scoped_projects p on p.id = o.project_id
        where ${authorized} and (${personal(sql`o.project_id`, sql`o.owner_id`)} or ${whereProject(sql`p.id`)} or ${directlyAccessible})
          and ${status === "archived" ? sql`o.is_archived = 1` : showArchived ? sql`1` : sql`o.is_archived = 0`}`;
    }
  }
}

export async function readWorkspace(
  database: AppDatabase,
  userId: string,
  timezone: string,
  input: WorkspaceReadInput,
  activeProjectId?: string,
): Promise<WorkspaceReadResult> {
  const projectScope = input.scope === "project" || Boolean(input.projectName);
  const includeArchived = input.includeArchived || input.status === "archived";
  let projectId: string | undefined;
  if (projectScope) {
    if (!input.projectName && !activeProjectId) throw new AgentValidationError("Name the project or open it first.");
    const projectMatch = input.projectName
      ? sql`lower(p.name) = lower(${input.projectName})`
      : sql`p.id = ${activeProjectId!}`;
    const matches = await database.all<{ id: string }>(sql`
      select p.id from projects p inner join project_members m on p.id = m.project_id
      where m.user_id = ${userId} and ${projectMatch}
      ${activeProjectId ? sql`order by (p.id = ${activeProjectId}) desc, p.id` : sql``} limit 2
    `);
    if (!matches.length) throw new AgentNotFoundError("No accessible project matched that request.");
    if (matches.length > 1 && matches[0]?.id !== activeProjectId) throw new AgentValidationError("Multiple accessible projects have that name. Open the intended project first.");
    projectId = matches[0]!.id;
  }

  const scope = projectId ? "project" : input.scope;
  const scopeLabel = scope === "project" ? input.projectName ?? "Current project"
    : scope === "personal" ? "Personal items" : scope === "owned" ? "Projects you own"
    : scope === "joined" ? "Projects shared with you" : scope === "shared" ? "Shared projects" : "Your workspace";
  const hasOtherMember = sql`exists (select 1 from project_members other where other.project_id = p.id and other.user_id != ${userId})`;
  const projectFilter = scope === "project" ? sql`p.id = ${projectId!}`
    : scope === "owned" ? sql`p.role = 'owner'` : scope === "joined" ? sql`p.role != 'owner'`
    : scope === "shared" ? hasOtherMember : scope === "personal" ? sql`not ${hasOtherMember}` : sql`1`;
  const personal = (id: SQL, actor: SQL) => scope === "personal" || scope === "workspace"
    ? sql`${id} is null and ${actor} = ${userId}` : sql`0`;
  const whereProject = (id: SQL) => scope === "personal" ? sql`0` : sql`${id} is not null`;
  const now = Date.now();
  const today = getLocalDateKey(now, timezone);
  const scheduledDay = input.schedule === "today" ? today : input.schedule === "tomorrow" ? addDaysToDateKey(today, 1) : undefined;
  const fromDate = input.from ?? scheduledDay;
  const throughDate = input.through ?? scheduledDay;
  const from = fromDate ? localDayStart(fromDate, timezone) : input.schedule === "upcoming" ? now : undefined;
  const through = throughDate ? localDayStart(addDaysToDateKey(throughDate, 1), timezone) : input.schedule === "overdue" ? now : undefined;
  const limit = Math.min(input.limit, Math.floor(36 / new Set(input.entities).size));
  const page = sql`limit ${limit} offset ${input.offset}`;

  const sections = [...new Set(input.entities)].map((entity) => {
    const inventory = inventoryQuery(entity, userId, input, whereProject, personal);
    const search = input.title ? sql`instr(lower(title), lower(${input.title})) > 0` : sql`1`;
    const targetColumn = entity === "tasks" ? sql`r.task_id` : sql`r.note_id`;
    const reminderEligible = entity === "tasks" || entity === "notes";
    const reminderFilter = input.withReminders && reminderEligible
      ? sql`and exists (select 1 from reminders r where r.user_id = ${userId} and ${targetColumn} = items.id and ${activeReminders})`
      : sql``;
    const filtered = sql`select * from (${inventory}) items where ${search} ${reminderFilter}
      ${from !== undefined ? sql`and at >= ${from}` : sql``}
      ${through !== undefined ? sql`and at < ${through}` : sql``}`;
    const groupsByTarget = input.mode === "by_target" && entity === "reminders";
    const groupKey = groupsByTarget ? sql`target` : sql`coalesce(project_id, '')`;
    const groupLabel = groupsByTarget ? sql`case target when 'task' then 'Tasks' else 'Notes' end` : sql`coalesce(project, 'No project')`;
    const list = input.mode === "list" || input.mode === "flow";
    const reminderCount = input.includeReminderCounts && reminderEligible
      ? sql`(select count(*) from reminders r where r.user_id = ${userId} and ${targetColumn} = page.id and ${activeReminders})`
      : sql`null`;
    const grouped = (input.mode === "by_project" || input.mode === "by_target") && entity !== "projects";
    const counters = sql`select ${groupKey} as key, ${groupLabel} as label, count(*) as amount from (${filtered}) group by 1, 2`;
    const emptyGroups = groupsByTarget
      ? sql`union all select types.key, types.label, 0 from (select 'task' as key, 'Tasks' as label union all select 'note', 'Notes') types
        where not exists (select 1 from (${filtered}) f where f.target = types.key)`
      : scope !== "personal" && input.mode === "by_project"
        ? sql`union all select p.id, p.name, 0 from scoped_projects p
          where not exists (select 1 from (${filtered}) f where f.project_id = p.id)`
        : sql``;
    return sql`select ${entity} as entity, (select count(*) from (${filtered})) as total,
      ${list ? sql`(select json_group_array(json_object('key', id, 'title', title, 'status', status,
        'project', project, 'target', target, 'at', at, 'reminderCount', ${reminderCount})) from (
          select * from (${filtered}) order by at is null, at, title collate nocase, id ${page}
        ) page)` : sql`'[]'`} as rows,
      ${grouped ? sql`(select json_group_array(json_object('key', key, 'label', label, 'count', amount)) from (
        select * from (${counters} ${emptyGroups}) order by amount desc, label collate nocase, key
        limit ${limit + 1} offset ${input.offset}
      ))` : sql`'[]'`} as groups`;
  });
  const rows = await database.all<{ entity: Entity; total: number; rows: string; groups: string }>(sql`
    with member_projects as (
      select p.id, p.name, p.is_archived, p.created_at, m.role from projects p
      inner join project_members m on p.id = m.project_id
      where m.user_id = ${userId}
    ), scoped_projects as (
      select p.* from member_projects p
      where (${includeArchived || scope === "project"} or p.is_archived = 0) and ${projectFilter}
    )
    ${sql.join(sections, sql` union all `)}
  `);
  return {
    kind: "workspace.read", mode: input.mode, scopeLabel, timezone, query: { ...input, limit }, scopeProjectId: projectId,
    sections: rows.map((row) => {
      const rows = JSON.parse(row.rows) as Section["rows"];
      const groups = JSON.parse(row.groups) as Section["groups"];
      return { entity: row.entity, total: row.total, rows, groups: groups.slice(0, limit),
        hasMore: groups.length > limit || ((input.mode === "list" || input.mode === "flow") && input.offset + rows.length < row.total) };
    }),
  };
}
