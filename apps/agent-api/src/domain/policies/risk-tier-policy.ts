import { FORBIDDEN_AGENT_ACTIONS, type AgentProposalPayload } from "@repo/contracts";

/**
 * Server-enforced risk tiers for Panda's workspace changes. The client toggle
 * only chooses between Review Mode and Auto Mode; the server decides what Auto
 * Mode may actually apply on its own.
 *
 * - Tier A: auto-applied in Auto Mode (with an action log + Undo), reviewed in Review Mode.
 * - Tier B: ALWAYS waits for explicit review, even in Auto Mode.
 * - Tier C: refused in every mode; never persisted as a proposal.
 */
export type RiskTier = "A" | "B" | "C";

export interface RiskTierDecision {
  readonly tier: RiskTier;
  /** User-facing explanation (product language, no internals). */
  readonly reason?: string;
}

export interface RiskTierContext {
  /** Projects the user belongs to that also have other members. */
  readonly sharedProjectIds: ReadonlySet<string>;
  /** Project IDs touched by the change that are not visible in the payload (e.g. an edited note's current project). */
  readonly touchedProjectIds?: readonly string[];
  /** Scraped pages, collaborator-authored or imported text was read earlier in this turn. */
  readonly untrustedContentInTurn: boolean;
  /** The Secret Scanner reported findings (warnings or blockers). */
  readonly hasSecretFindings?: boolean;
}

/** More than this many archive/cancel operations in one change is a bulk change. */
export const BULK_CHANGE_THRESHOLD = 2;

export const TIER_C_TOOL_NAMES: ReadonlySet<string> = new Set([
  "deleteAccount",
  "deleteProject",
  "updateOperationVisibility",
  "manageAdminSettings",
  ...FORBIDDEN_AGENT_ACTIONS.map((action) => action.split(":")[0]!),
]);

export function isTierCToolName(name: string): boolean {
  return TIER_C_TOOL_NAMES.has(name);
}

function collectProjectIds(value: unknown, into: Set<string>, depth = 0): void {
  if (depth > 6 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectProjectIds(item, into, depth + 1);
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if ((key === "projectId" || key === "linkedProjectId") && typeof entry === "string" && entry) into.add(entry);
    else if (entry && typeof entry === "object") collectProjectIds(entry, into, depth + 1);
  }
}

function countBulkRemovals(payload: AgentProposalPayload): number {
  switch (payload.proposalType) {
    case "task.actions":
      return payload.actions.filter((action) => action.selected !== false && action.status === "archived").length;
    case "habit.month_rollover":
      return payload.archive.length;
    case "workspace.bundle":
      return payload.changes.filter((change) =>
        ((change.kind === "task.create" || change.kind === "task.update") && change.status === "archived") ||
        (change.kind === "habit.update" && change.isArchived === true) ||
        change.kind === "reminder.cancel").length;
    default:
      return 0;
  }
}

function hasPublicVisibility(payload: AgentProposalPayload): boolean {
  const visibilities: unknown[] = [];
  if (payload.proposalType === "operation.create_draft") visibilities.push(payload.visibility);
  if (payload.proposalType === "workspace.bundle") {
    for (const change of payload.changes) {
      if (change.kind === "operation.create_draft") visibilities.push((change as { visibility?: unknown }).visibility);
    }
  }
  const metadata = payload.proposalType === "operation.revise_draft"
    ? payload.metadata as Record<string, unknown> | undefined : undefined;
  if (metadata && "visibility" in metadata) visibilities.push(metadata.visibility);
  return visibilities.some((visibility) => visibility !== undefined && visibility !== "private");
}

function hasSecretScanFindings(payload: AgentProposalPayload): boolean {
  if (payload.proposalType === "operation.create_draft" || payload.proposalType === "operation.revise_draft") {
    return (payload.secretScanFindings?.length ?? 0) > 0;
  }
  if (payload.proposalType === "workspace.bundle") {
    return payload.changes.some((change) =>
      (change.kind === "operation.create_draft" || change.kind === "operation.revise_draft") &&
      ((change as { secretScanFindings?: unknown[] }).secretScanFindings?.length ?? 0) > 0);
  }
  return false;
}

export function classifyProposalRiskTier(payload: AgentProposalPayload, context: RiskTierContext): RiskTierDecision {
  // ── Tier C: permanently forbidden ─────────────────────────────────────
  if (hasPublicVisibility(payload)) {
    return { tier: "C", reason: "Panda can't publish or share Operations. Open the draft in Builder to change its visibility yourself." };
  }
  if (/invite|share|visibility|admin|account|delete_project/i.test(payload.proposalType)) {
    return { tier: "C", reason: "That change has to be made by you directly in Folio." };
  }

  // ── Tier B: always reviewed ───────────────────────────────────────────
  if (context.untrustedContentInTurn) {
    return { tier: "B", reason: "This turn used outside or collaborator content, so please review before applying." };
  }
  const removals = countBulkRemovals(payload);
  if (removals > BULK_CHANGE_THRESHOLD) {
    return { tier: "B", reason: `This archives or cancels ${removals} items at once, so please review before applying.` };
  }
  if (context.hasSecretFindings || hasSecretScanFindings(payload)) {
    return { tier: "B", reason: "Secret Scanner flagged possible credentials, so please review before saving." };
  }
  const touched = new Set<string>(context.touchedProjectIds ?? []);
  collectProjectIds(payload, touched);
  if ([...touched].some((projectId) => context.sharedProjectIds.has(projectId))) {
    return { tier: "B", reason: "This changes a shared project, so please review before applying." };
  }

  return { tier: "A" };
}
