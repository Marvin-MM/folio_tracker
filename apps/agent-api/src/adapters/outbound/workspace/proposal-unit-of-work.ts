import type { BatchItem, BatchResponse } from "drizzle-orm/batch";
import { db, withDbRetry, type AppDatabase } from "@repo/db";
import type { ReminderRecord } from "@repo/db/schema";
import type { AppDomainEvent } from "@repo/core/providers/event-bus";
import { ReminderService } from "@repo/core/services/reminder-service";
import type { ProposalTransaction, ProposalUnitOfWork } from "../../../application/services/proposal-lifecycle-service";
import { TursoAgentThreadRepository } from "../persistence/turso-agent-thread-repository";
import { WorkspaceAcidAdapter } from "./workspace-acid-adapter";

// Drizzle's database-level batch opens a separate transaction. Execute its
// query builders on the already-held writer, preserving tuple order and mapping.
async function batchInTransaction<U extends BatchItem<"sqlite">, T extends readonly [U, ...U[]]>(
  queries: T,
): Promise<BatchResponse<T>> {
  const results: unknown[] = [];
  for (const query of queries) results.push(await query);
  return results as BatchResponse<T>;
}

class DeferredReminderService extends ReminderService {
  constructor(
    database: AppDatabase,
    private readonly dispatcher: ReminderService,
    private readonly defer: ProposalTransaction["afterCommit"],
  ) {
    super({ database });
  }

  override async dispatchScheduledReminder(reminder: ReminderRecord) {
    this.defer(() => this.dispatcher.dispatchScheduledReminder(reminder));
    return false;
  }

  override async emitControlEventsSafely(events: AppDomainEvent[]) {
    this.defer(() => this.dispatcher.emitControlEventsSafely(events));
  }
}

export class TursoProposalUnitOfWork implements ProposalUnitOfWork {
  private readonly dispatcher: ReminderService;

  constructor(private readonly database = db) {
    this.dispatcher = new ReminderService({ database });
  }

  async run<T>(operation: (scope: ProposalTransaction) => Promise<T>) {
    const committed = await withDbRetry(() => this.database.transaction(async (tx) => {
      const effects: Array<() => Promise<unknown>> = [];
      const afterCommit = (effect: () => Promise<unknown>) => {
        effects.push(effect);
      };
      const database: AppDatabase = Object.assign(tx, { batch: batchInTransaction });
      const reminderService = new DeferredReminderService(database, this.dispatcher, afterCommit);
      const result = await operation({
        threadRepo: new TursoAgentThreadRepository(database),
        workspace: new WorkspaceAcidAdapter({ database, reminderService }),
        afterCommit,
      });
      return { result, effects };
    }));
    for (const effect of committed.effects) {
      void effect().catch(() => console.warn("Agent post-commit work failed."));
    }
    return committed.result;
  }
}
