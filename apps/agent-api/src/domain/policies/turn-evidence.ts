/**
 * What the current turn has actually read. The workspace tools record it; the
 * streamed-UI policy consults it before anything Panda draws reaches the user.
 */
export interface TurnEvidence {
  /** At least one live workspace read completed in this turn. */
  hasVerifiedRead: boolean;
  /** Collaborator-authored, imported, or web text entered the model context this turn. */
  hasUntrustedContent: boolean;
  /** Normalized habit title → exact completion rate from this turn's reads. */
  readonly verifiedHabitRates: Map<string, number>;
}

export function createTurnEvidence(): TurnEvidence {
  return { hasVerifiedRead: false, hasUntrustedContent: false, verifiedHabitRates: new Map() };
}

export function normalizeEvidenceLabel(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}
