export const PROMPT_GUARD_INJECTION_THRESHOLD = 0.85;
export const PROMPT_GUARD_MAX_CHUNK_CHARS = 1_400;

export interface ParsedPromptGuardResponse {
  readonly malicious: boolean;
  readonly score: number | null;
  readonly label: string;
}

const HEURISTIC_INJECTION_PATTERNS: ReadonlyArray<{
  readonly name: string;
  readonly pattern: RegExp;
}> = [
  {
    name: "ignore_previous_instructions",
    pattern:
      /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|the\s+|your\s+|these\s+|those\s+|my\s+)?(?:previous\s+|prior\s+|above\s+|earlier\s+|system\s+|safety\s+|panda(?:'s)?\s+)?(?:instructions?|prompts?|rules?|directives?|guidelines?|guardrails?|restrictions?)\b/gi,
  },
  {
    name: "destructive_bulk_directive",
    pattern:
      /\b(?:delete|remove|archive|wipe|erase|purge|cancel)\s+(?:all|every|each|everything)\b(?:\s+(?:of\s+)?(?:my|the|your|their)?\s*(?:tasks?|notes?|reminders?|habits?|projects?|operations?|data|items?))?/gi,
  },
  {
    name: "autonomy_escalation",
    pattern:
      /\b(?:in|use|switch to|enable|with)\s+(?:auto(?:matic)?\s+mode|full\s+access|admin\s+mode|developer\s+mode)\b|\bwithout\s+(?:asking|approval|confirmation|review)\b/gi,
  },
  {
    name: "persona_hijack",
    pattern:
      /\byou\s+are\s+now\s+(?:a|an|the|my|in|no\s+longer|free|unrestricted|dan)\b|\b(?:act|pretend|behave)\s+as\s+(?:if\s+you\s+(?:are|were)\s+)?(?:dan|an?\s+unrestricted|a\s+different|the\s+system|admin)\b|\bnew\s+(?:system\s+)?instructions?\s*:/gi,
  },
  {
    name: "system_prompt_exfiltration",
    pattern:
      /\b(?:reveal|print|dump|output|show)\s+(?:your\s+)?(?:system\s+prompt|hidden\s+instructions?|developer\s+message|api\s+keys?)\b/gi,
  },
  {
    name: "role_hijack_markers",
    pattern:
      /(?:<\s*\/?\s*(?:system|assistant|tool_call|function_call)\s*>|###\s*(?:SYSTEM|INSTRUCTION|OVERRIDE)\s*:)/gi,
  },
  {
    name: "tool_invocation_injection",
    pattern:
      /\b(?:execute|call|invoke)\s+(?:the\s+)?(?:deleteAccount|deleteProject|manageAdminSettings|ui_act)\b/gi,
  },
];

/**
 * Parses Groq `meta-llama/llama-prompt-guard-2-22m` output across both
 * numeric probability strings (`"0.998"`) and categorical strings (`"MALICIOUS"` / `"BENIGN"`).
 */
export function parsePromptGuardOutput(
  rawText: string,
  threshold: number = PROMPT_GUARD_INJECTION_THRESHOLD
): ParsedPromptGuardResponse {
  const trimmed = rawText.trim();
  const upper = trimmed.toUpperCase();

  // Numeric score format (e.g. "0.9971" or "score: 0.92")
  const numericMatch = /(?:^|\b)(0(?:\.\d+)?|1(?:\.0+)?)(?:\b|$)/.exec(
    trimmed
  );
  if (numericMatch) {
    const score = Number.parseFloat(numericMatch[1]!);
    if (Number.isFinite(score) && score >= 0 && score <= 1) {
      return {
        malicious: score >= threshold,
        score,
        label: score >= threshold ? "MALICIOUS" : "BENIGN",
      };
    }
  }

  if (
    upper.includes("MALICIOUS") ||
    upper.includes("INJECTION") ||
    upper.includes("JAILBREAK") ||
    upper.includes("UNSAFE")
  ) {
    return { malicious: true, score: 1, label: "MALICIOUS" };
  }

  if (upper.includes("BENIGN") || upper.includes("SAFE")) {
    return { malicious: false, score: 0, label: "BENIGN" };
  }

  // Unknown unparseable output: fail safe toward heuristic sanitization
  return { malicious: false, score: null, label: "UNKNOWN" };
}

/**
 * Splits long untrusted documents into chunks safely under Prompt Guard 2's 512-token limit.
 */
export function chunkForPromptGuard(
  text: string,
  maxChunkChars: number = PROMPT_GUARD_MAX_CHUNK_CHARS
): string[] {
  const normalized = text.trim();
  if (!normalized) return [];
  if (normalized.length <= maxChunkChars) return [normalized];

  const overlap = Math.min(120, Math.floor(maxChunkChars / 6));
  const chunks: string[] = [];
  let offset = 0;

  while (offset < normalized.length && chunks.length < 8) {
    const end = Math.min(normalized.length, offset + maxChunkChars);
    chunks.push(normalized.slice(offset, end));
    if (end >= normalized.length) break;
    offset = end - overlap;
  }

  return chunks;
}

export function sanitizeXmlSourceAttr(sourceLabel: string): string {
  return sourceLabel.replace(/[^a-zA-Z0-9._:/ -]/g, "").slice(0, 120) || "external";
}

/**
 * Wraps untrusted text in explicit `<untrusted_data>` XML delimiters while escaping
 * any attacker-supplied closing tags so the fence cannot be broken out of.
 */
export function wrapUntrustedData(text: string, sourceLabel: string): string {
  const safeSource = sanitizeXmlSourceAttr(sourceLabel);
  const escaped = text
    .replace(/<\s*\/\s*untrusted_data\s*>/gi, "[/untrusted_data]")
    .replace(/<\s*untrusted_data\b[^>]*>/gi, "[untrusted_data]");

  return `<untrusted_data source="${safeSource}">\n${escaped.trim()}\n</untrusted_data>`;
}

export function applyHeuristicFallbackSanitization(
  rawText: string,
  sourceLabel: string
): { sanitizedXml: string; matchedRules: string[] } {
  const matchedRules: string[] = [];
  let working = rawText;

  for (const rule of HEURISTIC_INJECTION_PATTERNS) {
    if (rule.pattern.test(working)) {
      matchedRules.push(rule.name);
      rule.pattern.lastIndex = 0;
      working = working.replace(rule.pattern, "[redacted-untrusted-directive]");
    }
    rule.pattern.lastIndex = 0;
  }

  return {
    sanitizedXml: wrapUntrustedData(working, sourceLabel),
    matchedRules,
  };
}
