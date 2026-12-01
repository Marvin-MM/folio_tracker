import { NotFoundError, ValidationError } from "@repo/core/dal/errors";
import {
  DrizzleOperationsSocialRepository,
  type OperationsSocialRepository,
} from "@repo/core/dal/operations-social";
import {
  DrizzleProjectRepository,
  type ProjectRepository,
} from "@repo/core/dal/project-repository";
import {
  DrizzleReminderRepository,
  type ReminderRepository,
} from "@repo/core/dal/reminder-repository";
import {
  DrizzleUserRepository,
  type UserRepository,
} from "@repo/core/dal/user-repository";
import { db, withDbRetry, type AppDatabase } from "@repo/db";
import { defaultEventBus, type EventBus } from "@repo/core/providers/event-bus";
import {
  buildCancelledReminderEvent,
  ReminderService,
} from "./reminder-service";

export interface AccountServiceDeps {
  database?: AppDatabase;
  users?: UserRepository;
  projects?: ProjectRepository;
  reminders?: ReminderRepository;
  operationsSocial?: OperationsSocialRepository;
  eventBus?: EventBus;
}

export interface DeleteAccountResult {
  deleted: true;
  cancelledReminderCount: number;
  deletedHandle?: string | null;
  deletedPublicSlugs?: string[];
}

export class AccountService {
  private readonly database: AppDatabase;
  private readonly users: UserRepository;
  private readonly projects: ProjectRepository;
  private readonly reminders: ReminderRepository;
  private readonly operationsSocial: OperationsSocialRepository;
  private readonly reminderService: ReminderService;

  constructor(deps: AccountServiceDeps = {}) {
    this.database = deps.database ?? db;
    this.users = deps.users ?? new DrizzleUserRepository(this.database);
    this.projects = deps.projects ?? new DrizzleProjectRepository(this.database);
    this.reminders = deps.reminders ?? new DrizzleReminderRepository(this.database);
    this.operationsSocial = deps.operationsSocial ?? new DrizzleOperationsSocialRepository(this.database);
    this.reminderService = new ReminderService({
      database: this.database,
      reminders: this.reminders,
      eventBus: deps.eventBus ?? defaultEventBus,
    });
  }

  /**
   * Safely offboards a user account:
   * 1. Blocks deletion with a clear `ValidationError` if the user is the sole
   *    `owner` of any project with other active members.
   * 2. Collects all active `scheduled` reminder IDs (personal + owned projects)
   *    and public operation slugs inside an ACID transaction BEFORE cascading user deletion.
   * 3. Post-commit, emits batched
   *    `app/reminder.cancelled` events.
   */
  async deleteAccount(userId: string): Promise<DeleteAccountResult> {
    const { cancelledEvents, deletedHandle, deletedPublicSlugs } =
      await withDbRetry(() =>
        this.database.transaction(async (tx) => {
          const user = await this.users.getById(userId, tx);
          if (!user) {
            throw new NotFoundError("Account not found.");
          }

          const blockingProjects =
            await this.projects.listSoleOwnedSharedProjects(userId, tx);
          if (blockingProjects.length > 0) {
            const names = blockingProjects
              .map((p) => `"${p.projectName}"`)
              .join(", ");
            throw new ValidationError(
              `You are the sole owner of shared project(s) with active members (${names}). Remove other members, transfer ownership, or delete those projects before deleting your account.`
            );
          }

          // Preserve co-owned shared projects by transferring `projects.owner_id` to
          // another active owner before `ON DELETE CASCADE` removes the user row.
          await this.projects.reassignCoOwnedProjectsBeforeUserDeletion(
            userId,
            tx
          );

          const publicSlugs =
            await this.operationsSocial.listPublicSlugsForOwner(userId, tx);

          const activeScheduled =
            await this.reminders.findActiveScheduledForUserAccountDeletion(
              userId,
              tx
            );

          const deleted = await this.users.deleteUserAccount(userId, tx);
          if (!deleted) {
            throw new NotFoundError("Account not found.");
          }

          return {
            deletedHandle: user.handle ?? null,
            deletedPublicSlugs: publicSlugs,
            cancelledEvents: activeScheduled.map((row) =>
              buildCancelledReminderEvent({
                reminderId: row.id,
                userId: row.userId,
                version: row.version,
              })
            ),
          };
        })
      );

    if (cancelledEvents.length > 0) {
      await this.reminderService.emitControlEventsSafely(cancelledEvents);
    }

    return {
      deleted: true,
      cancelledReminderCount: cancelledEvents.length,
      deletedHandle,
      deletedPublicSlugs,
    };
  }
}

export const accountService = new AccountService();
