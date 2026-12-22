import { and, count, desc, eq, lte, sql } from "drizzle-orm";
import { db, withDbRetry, type AppDatabase, type DbExecutor } from "@repo/db";
import {
  notifications,
  pushSubscriptions,
  testEmailReservations,
  type NotificationRecord,
  type PushSubscriptionRecord,
} from "@repo/db/schema";

export interface CreateNotificationInput {
  userId: string;
  type: string;
  title: string;
  body: string;
  deepLink?: string | null;
  deliveryKey?: string | null;
  entityType?: string | null;
  entityId?: string | null;
}

export interface UpsertPushSubscriptionInput {
  userId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  userAgent?: string | null;
}

export interface NotificationRepository {
  reserveTestEmail(userId: string, requestId: string): Promise<boolean>;
  create(
    input: CreateNotificationInput,
    executor?: DbExecutor
  ): Promise<NotificationRecord>;
  createIdempotent(
    input: CreateNotificationInput,
    executor?: DbExecutor
  ): Promise<{ notification: NotificationRecord | null; inserted: boolean }>;
  listRecentForUser(
    userId: string,
    limit?: number
  ): Promise<NotificationRecord[]>;
  countUnreadForUser(userId: string): Promise<number>;
  hasNotificationForEntity(
    userId: string,
    type: string,
    entityId: string
  ): Promise<boolean>;
  markRead(userId: string, notificationId: string): Promise<boolean>;
  markAllRead(userId: string): Promise<number>;
  upsertPushSubscription(
    input: UpsertPushSubscriptionInput
  ): Promise<PushSubscriptionRecord>;
  /** Swaps a replaced endpoint in place. Returns false when the user has no such endpoint. */
  replacePushSubscription(
    userId: string,
    oldEndpoint: string,
    next: Pick<UpsertPushSubscriptionInput, "endpoint" | "p256dh" | "auth">
  ): Promise<boolean>;
  listPushSubscriptionsForUser(
    userId: string
  ): Promise<PushSubscriptionRecord[]>;
  countPushSubscriptionsForUser(userId: string): Promise<number>;
  pruneExpiredDevice(device: PushSubscriptionRecord): Promise<boolean>;
  deletePushSubscriptionForUser(userId: string, endpoint: string): Promise<void>;
}

export class DrizzleNotificationRepository implements NotificationRepository {
  constructor(private readonly database: AppDatabase = db) {}

  async reserveTestEmail(userId: string, requestId: string): Promise<boolean> {
    const table = testEmailReservations;
    const nowMs = sql`CAST(unixepoch('subsec') * 1000 AS INTEGER)`;
    // One atomic batch on the primary. A worker retry can reuse its reservation
    // and Resend idempotency key, even when both slots are already occupied.
    const [, , reservation] = await withDbRetry(() => this.database.batch([
      this.database.delete(table).where(and(
        eq(table.userId, userId),
        lte(table.reservedAt, sql`${nowMs} - ${24 * 60 * 60 * 1000}`),
      )),
      this.database.run(sql`
        INSERT INTO ${table} (user_id, request_id, reserved_at)
        SELECT ${userId}, ${requestId}, ${nowMs}
        WHERE (SELECT COUNT(*) FROM ${table} WHERE ${table.userId} = ${userId}) < 2
        ON CONFLICT (user_id, request_id) DO NOTHING
      `),
      this.database.select({ id: table.requestId }).from(table)
        .where(and(eq(table.userId, userId), eq(table.requestId, requestId))),
    ]));
    return reservation.length > 0;
  }

  async create(
    input: CreateNotificationInput,
    executor: DbExecutor = this.database
  ): Promise<NotificationRecord> {
    const [created] = await executor
      .insert(notifications)
      .values({
        userId: input.userId,
        type: input.type,
        title: input.title,
        body: input.body,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        deepLink: input.deepLink ?? null,
        deliveryKey: input.deliveryKey ?? null,
        isRead: false,
        createdAt: Date.now(),
      })
      .returning();

    if (!created) {
      throw new Error("Failed to insert notification record.");
    }
    return created;
  }

  async createIdempotent(
    input: CreateNotificationInput,
    executor: DbExecutor = this.database
  ): Promise<{ notification: NotificationRecord | null; inserted: boolean }> {
    const [created] = await withDbRetry(() =>
      executor
        .insert(notifications)
        .values({
          userId: input.userId,
          type: input.type,
          title: input.title,
          body: input.body,
          entityType: input.entityType ?? null,
          entityId: input.entityId ?? null,
          deepLink: input.deepLink ?? null,
          deliveryKey: input.deliveryKey ?? null,
          isRead: false,
          createdAt: Date.now(),
        })
        .onConflictDoNothing()
        .returning()
    );

    if (!created) {
      return { notification: null, inserted: false };
    }
    return { notification: created, inserted: true };
  }

  async listRecentForUser(
    userId: string,
    limit = 20
  ): Promise<NotificationRecord[]> {
    return this.database
      .select()
      .from(notifications)
      .where(eq(notifications.userId, userId))
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(limit);
  }

  async countUnreadForUser(userId: string): Promise<number> {
    const [row] = await this.database
      .select({ value: count() })
      .from(notifications)
      .where(
        and(eq(notifications.userId, userId), eq(notifications.isRead, false))
      );

    return row?.value ?? 0;
  }

  async hasNotificationForEntity(
    userId: string,
    type: string,
    entityId: string
  ): Promise<boolean> {
    const [row] = await this.database
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.type, type),
          eq(notifications.entityId, entityId)
        )
      )
      .limit(1);

    return Boolean(row);
  }

  async markRead(userId: string, notificationId: string): Promise<boolean> {
    const updated = await withDbRetry(() =>
      this.database
        .update(notifications)
        .set({ isRead: true })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.userId, userId),
            eq(notifications.isRead, false)
          )
        )
        .returning({ id: notifications.id })
    );

    return updated.length > 0;
  }

  async markAllRead(userId: string): Promise<number> {
    const updated = await withDbRetry(() =>
      this.database
        .update(notifications)
        .set({ isRead: true })
        .where(and(eq(notifications.userId, userId), eq(notifications.isRead, false)))
        .run()
    );

    return updated.rowsAffected;
  }

  /**
   * Atomic SQLite UPSERT on unique `endpoint`: reassigns `userId` to the
   * currently authenticated user on shared devices with zero TOCTOU race.
   */
  async upsertPushSubscription(
    input: UpsertPushSubscriptionInput
  ): Promise<PushSubscriptionRecord> {
    return withDbRetry(async () => {
      const now = Date.now();
      const [upserted] = await this.database
        .insert(pushSubscriptions)
        .values({
          userId: input.userId,
          endpoint: input.endpoint,
          p256dh: input.p256dh,
          auth: input.auth,
          userAgent: input.userAgent ?? null,
          createdAt: now,
        })
        .onConflictDoUpdate({
          target: pushSubscriptions.endpoint,
          set: {
            userId: input.userId,
            p256dh: input.p256dh,
            auth: input.auth,
            userAgent: input.userAgent ?? null,
          },
        })
        .returning();

      if (!upserted) {
        throw new Error("Failed to persist push subscription.");
      }
      return upserted;
    });
  }

  async replacePushSubscription(
    userId: string,
    oldEndpoint: string,
    next: Pick<UpsertPushSubscriptionInput, "endpoint" | "p256dh" | "auth">
  ): Promise<boolean> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const [previous] = await tx
          .delete(pushSubscriptions)
          .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, oldEndpoint)))
          .returning({ userAgent: pushSubscriptions.userAgent });
        if (!previous) return false;
        const row = { userId, ...next, userAgent: previous.userAgent };
        await tx
          .insert(pushSubscriptions)
          .values({ ...row, createdAt: Date.now() })
          .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: row });
        return true;
      })
    );
  }

  async listPushSubscriptionsForUser(
    userId: string
  ): Promise<PushSubscriptionRecord[]> {
    return this.database
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId))
      .orderBy(desc(pushSubscriptions.createdAt));
  }

  async countPushSubscriptionsForUser(userId: string): Promise<number> {
    const [row] = await this.database
      .select({ value: count() })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId));

    return row?.value ?? 0;
  }

  async pruneExpiredDevice(device: PushSubscriptionRecord): Promise<boolean> {
    const result = await withDbRetry(() =>
      this.database
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.id, device.id),
            eq(pushSubscriptions.userId, device.userId),
            eq(pushSubscriptions.p256dh, device.p256dh),
            eq(pushSubscriptions.auth, device.auth)
          )
        )
        .run()
    );
    return result.rowsAffected > 0;
  }

  async deletePushSubscriptionForUser(
    userId: string,
    endpoint: string
  ): Promise<void> {
    await withDbRetry(() =>
      this.database
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.userId, userId),
            eq(pushSubscriptions.endpoint, endpoint)
          )
        )
    );
  }
}

export const notificationRepository: NotificationRepository =
  new DrizzleNotificationRepository(db);
