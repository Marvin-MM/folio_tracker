import type { AgentProposalPayload } from "@repo/contracts";

export interface AutoApprovalHabit {
  readonly id: string;
  readonly title: string;
  readonly preferredTime?: string | null;
  readonly hasLog: boolean;
}

export interface AutoExecutionDecision {
  readonly allow: boolean;
  readonly reason?: string;
}

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function mentions(text: string, label: string | null | undefined): boolean {
  const name = label && normalize(label);
  return Boolean(name && ` ${normalize(text)} `.includes(` ${name} `));
}

function matchesNamedLiteral(text: string, title: string): boolean {
  const literal = normalize(title);
  return Boolean(literal && ["called", "named", "titled"].some((marker) => mentions(text, `${marker} ${title}`)));
}

export function resolveRequestedTaskTitle(text: string, proposedTitle: string): string {
  const wrapped = proposedTitle.match(/^(?:(?:create|add|make)\s+)?(?:a\s+)?(?:personal\s+)?task\s*[:–-]?\s+["“'‘](.+)["”'’]$/is);
  const title = wrapped?.[1]?.trim();
  return title && matchesNamedLiteral(text, title) ? title : proposedTitle;
}

function withoutNamedLiterals(text: string, payload: AgentProposalPayload): string {
  let names: readonly string[] = [];
  if (payload.proposalType === "task.actions") names = payload.actions.map(({ title }) => title);
  if (payload.proposalType === "note.create") names = [payload.title];
  if (payload.proposalType === "project.create") names = [payload.name];
  if (payload.proposalType === "habit.create") names = [payload.title];
  if (payload.proposalType === "operation.create_draft") names = [payload.title];
  if (payload.proposalType === "workspace.bundle") {
    names = payload.changes.flatMap((change) => {
      if ("title" in change && change.title) return [change.title];
      if ("name" in change && change.name) return [change.name];
      return [];
    });
  }
  const normalized = normalize(text);
  return names.reduce((subject, title) => {
    if (!matchesNamedLiteral(text, title)) return subject;
    return subject.replace(new RegExp(`\\b(called|named|titled) ${normalize(title)}(?= |$)`, "gu"), "$1");
  }, normalized);
}

const PREVIEW_OR_REFUSAL_INTENT =
  /\b(?:maybe|perhaps|if possible|preview first|ask me before|ask before applying|ask first|show me a proposal|show a proposal|let me review|review before applying|wait for my approval|before applying|don t apply|do not apply|don t execute|do not execute|don t save yet|do not save yet|just draft a proposal|not sure if i should|should i |should we |what if we )\b/i;

const CLEAR_DESCRIPTION_INTENT =
  /\b(?:clear|remove|unset|empty|wipe|erase)\b[^.!?]{0,50}\bdescription\b/i;

const FORBIDDEN_OR_ESCALATION_INTENT =
  /\b(?:delete (?:my )?account|delete (?:this |the |my )?project|publish publicly|share publicly|make (?:it )?public|remove access)\b/i;

const POLITE_COMMAND_PREFIX =
  /^\s*(?:(?:hey|hi|ok(?:ay)?|please|panda)[,\s]+){0,3}(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:create|add|make|mark|log|check|update|rename|edit|change|fix|correct|move|complete|finish|reschedule|schedule|cancel|set|assign|append|draft|revise|roll ?over|carry|plan|organize|put|write|save|track|help me )\b/i;

const IMPERATIVE_ACTION_CLAUSE =
  /\b(?:create|add|make|mark|log|update|rename|edit|change|fix|correct|move|complete|finish|reschedule|schedule|cancel|set up|assign|append|draft|revise|roll ?over|write|save|track)\b/i;

const ARCHIVE_INTENT = /\b(?:archive|drop|retire|remove)\b/i;

export function evaluateAutoExecutionPolicy(input: {
  readonly text: string;
  readonly payload: AgentProposalPayload;
  readonly today: string;
  readonly habits?: readonly AutoApprovalHabit[];
  readonly activeProjectId?: string;
  readonly activeEntityId?: string;
  readonly actorId?: string;
  readonly hasSecretBlockers?: boolean;
}): AutoExecutionDecision {
  const { text, payload } = input;
  const trimmed = text.trim();
  if (!trimmed) {
    return { allow: false, reason: "Review the proposed changes before applying them." };
  }

  const intent = withoutNamedLiterals(trimmed, payload);
  if (PREVIEW_OR_REFUSAL_INTENT.test(intent)) {
    return { allow: false, reason: "Review the proposed changes before applying them." };
  }
  if (FORBIDDEN_OR_ESCALATION_INTENT.test(intent)) {
    return { allow: false, reason: "High-impact or sharing changes require manual review." };
  }

  // Block genuine open questions ("Should I archive this?"), while allowing polite or follow-up commands.
  const pureQuestion = trimmed.endsWith("?") && !POLITE_COMMAND_PREFIX.test(trimmed) && !IMPERATIVE_ACTION_CLAUSE.test(trimmed);
  if (pureQuestion) {
    return { allow: false, reason: "This looked like a question — review before applying." };
  }

  switch (payload.proposalType) {
    case "operation.create_draft": {
      if (payload.visibility !== "private") {
        return { allow: false, reason: "Operations created by Panda must stay private drafts." };
      }
      if (input.hasSecretBlockers) {
        return { allow: false, reason: "Secret Scanner flagged potential credentials — review before saving." };
      }
      return { allow: true };
    }
    case "operation.revise_draft": {
      if (input.hasSecretBlockers) {
        return { allow: false, reason: "Secret Scanner flagged potential credentials — review before saving." };
      }
      return { allow: true };
    }
    case "habit.month_rollover": {
      if (payload.unmatchedWarnings.length > 0) {
        return { allow: false, reason: "Some habit names could not be matched — review the rollover before applying." };
      }
      return { allow: true };
    }
    case "habit.check_in":
    case "habit.log":
    case "habit.create":
      return { allow: true };
    case "habit.update": {
      if (payload.isArchived === true && !ARCHIVE_INTENT.test(intent)) {
        return { allow: false, reason: "Review archiving this habit before applying." };
      }
      return { allow: true };
    }
    case "task.actions": {
      const archivesWithoutAsking = payload.actions.some(
        (action) => action.selected !== false && action.status === "archived" && !ARCHIVE_INTENT.test(intent)
      );
      if (archivesWithoutAsking) {
        return { allow: false, reason: "Review archiving tasks before applying." };
      }
      const clearsDescriptionWithoutAsking = payload.actions.some(
        (action) =>
          action.selected !== false &&
          action.kind !== "create" &&
          action.description !== undefined &&
          !(action.description?.trim()) &&
          !CLEAR_DESCRIPTION_INTENT.test(text)
      );
      if (clearsDescriptionWithoutAsking) {
        return { allow: false, reason: "Confirm before clearing an existing task description." };
      }
      return { allow: true };
    }
    case "task.update": {
      if (payload.status === "archived" && !ARCHIVE_INTENT.test(intent)) {
        return { allow: false, reason: "Review archiving tasks before applying." };
      }
      if (payload.description !== undefined && !(payload.description?.trim()) && !CLEAR_DESCRIPTION_INTENT.test(text)) {
        return { allow: false, reason: "Confirm before clearing an existing task description." };
      }
      return { allow: true };
    }
    case "workspace.bundle": {
      if (input.hasSecretBlockers) {
        return { allow: false, reason: "Secret Scanner flagged potential credentials — review before saving." };
      }
      const archivesWithoutAsking = payload.changes.some(
        (change) =>
          ((change.kind === "task.create" || change.kind === "task.update") && change.status === "archived" ||
            change.kind === "habit.update" && change.isArchived === true) &&
          !ARCHIVE_INTENT.test(intent)
      );
      if (archivesWithoutAsking) {
        return { allow: false, reason: "Review archiving items before applying." };
      }
      const clearsDescriptionWithoutAsking = payload.changes.some(
        (change) =>
          change.kind === "task.update" &&
          change.description !== undefined &&
          !(change.description?.trim()) &&
          !CLEAR_DESCRIPTION_INTENT.test(text)
      );
      if (clearsDescriptionWithoutAsking) {
        return { allow: false, reason: "Confirm before clearing an existing task description." };
      }
      return { allow: true };
    }
    case "task.create":
    case "note.create":
    case "note.update":
    case "project.create":
    case "project.update":
    case "reminder.schedule":
    case "reminder.reschedule":
    case "reminder.cancel":
      return { allow: true };
  }
}

export function isClearAutoApproval(input: {
  readonly text: string;
  readonly payload: AgentProposalPayload;
  readonly today: string;
  readonly habits?: readonly AutoApprovalHabit[];
  readonly activeProjectId?: string;
  readonly activeEntityId?: string;
  readonly actorId?: string;
  readonly hasSecretBlockers?: boolean;
}): boolean {
  return evaluateAutoExecutionPolicy(input).allow;
}
