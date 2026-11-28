import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import { db, withDbRetry, type AppDatabase, type DbExecutor } from "@/server/db";
import { notificationOutbox } from "@/server/db/schema";
import {
  defaultEventBus,
  type AppDomainEvent,
  type EventBus,
} from "@/server/providers/event-bus";

type NotificationEvent = Extract<
  AppDomainEvent,
  {
    name:
      | "app/project.invited"
      | "app/operation.invited_in_app"
      | "app/operation.invited_email"
      | "app/habit.monitor_requested"
      | "app/habit.monitor_invited"
      | "app/habit.comment_posted"
      | "app/operation.step_flagged";
  }
>;

function encryptionKey() {
  const secret = process.env.NOTIFICATION_OUTBOX_SECRET || process.env.BETTER_AUTH_SECRET;
  if (!secret)
    throw new Error("Notification outbox encryption requires a configured secret.");
  return Buffer.from(hkdfSync("sha256", secret, "", "folio/notification-outbox/v1", 32));
}

/** Keep invitation bearer tokens and personal previews out of plaintext database backups. */
export async function enqueueNotification<T extends NotificationEvent>(
  tx: DbExecutor,
  actorId: string,
  createdAt: number,
  event: T
): Promise<T> {
  if (!event.id) throw new Error("A durable notification requires an event ID.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(Buffer.from(event.id));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify(event), "utf8"),
    cipher.final(),
  ]);
  const envelope = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
    "base64"
  );
  await tx
    .insert(notificationOutbox)
    .values({ id: event.id, actorId, envelope, createdAt });
  return event;
}

export async function dispatchQueuedNotification(
  database: AppDatabase,
  bus: EventBus,
  event: NotificationEvent
) {
  try {
    await bus.emit(event);
    await withDbRetry(() =>
      database.delete(notificationOutbox).where(eq(notificationOutbox.id, event.id!))
    );
  } catch {
    console.warn("Notification queued for reconciliation", event.id);
  }
}

export type OutboxCursor = Pick<typeof notificationOutbox.$inferSelect, "id" | "createdAt">;

export async function reconcileNotifications(
  database = db,
  bus = defaultEventBus,
  options: {
    cutoff?: number;
    after?: OutboxCursor;
    retryQuarantine?: boolean;
    nowMs?: number;
  } = {}
) {
  const { after, retryQuarantine, nowMs = Date.now() } = options;
  const cutoff = options.cutoff ?? nowMs - 60_000;
  const rows = await database
    .select()
    .from(notificationOutbox)
    .where(
      and(
        retryQuarantine
          ? isNotNull(notificationOutbox.quarantinedAt)
          : isNull(notificationOutbox.quarantinedAt),
        retryQuarantine ? undefined : lte(notificationOutbox.createdAt, cutoff),
        after &&
          or(
            gt(notificationOutbox.createdAt, after.createdAt),
            and(
              eq(notificationOutbox.createdAt, after.createdAt),
              gt(notificationOutbox.id, after.id)
            )
          )
      )
    )
    .orderBy(asc(notificationOutbox.createdAt), asc(notificationOutbox.id))
    .limit(200);
  const last = rows.at(-1);
  const next =
    rows.length === 200 && last ? { id: last.id, createdAt: last.createdAt } : null;
  if (!rows.length) return { delivered: 0, unreadable: 0, next };
  const key = encryptionKey();
  const events: NotificationEvent[] = [];
  const unreadableIds: string[] = [];
  for (const { id, envelope } of rows) {
    try {
      const bytes = Buffer.from(envelope, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(id));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const plaintext = Buffer.concat([
        decipher.update(bytes.subarray(28)),
        decipher.final(),
      ]);
      events.push(JSON.parse(plaintext.toString("utf8")) as NotificationEvent);
    } catch {
      unreadableIds.push(id);
    }
  }
  if (!retryQuarantine && unreadableIds.length) {
    await withDbRetry(() => database.update(notificationOutbox)
      .set({ quarantinedAt: nowMs })
      .where(and(isNull(notificationOutbox.quarantinedAt), inArray(notificationOutbox.id, unreadableIds))));
    console.error("Quarantined unreadable notification events", { count: unreadableIds.length });
  }
  // Events contain bounded previews and URLs. Keep each provider request small.
  for (let i = 0; i < events.length; i += 20) {
    const batch = events.slice(i, i + 20);
    await bus.emit(batch);
    await withDbRetry(() =>
      database.delete(notificationOutbox).where(
        inArray(
          notificationOutbox.id,
          batch.map((event) => event.id!)
        )
      )
    );
  }
  return { delivered: events.length, unreadable: unreadableIds.length, next };
}

/** The caller records the operator and deletion count in the same transaction. */
export async function purgeAgedNotificationQuarantine(tx: DbExecutor, nowMs: number) {
  const eligible = tx.select({ id: notificationOutbox.id }).from(notificationOutbox)
    .where(lte(notificationOutbox.quarantinedAt, nowMs - 14 * 86_400_000))
    .orderBy(notificationOutbox.quarantinedAt, notificationOutbox.createdAt, notificationOutbox.id)
    .limit(200);
  const deleted = await tx.delete(notificationOutbox).where(inArray(notificationOutbox.id, eligible))
    .returning({ id: notificationOutbox.id });
  return deleted.length;
}
