import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assertProjectRole,
  createDrizzleMembershipLookup,
} from "@repo/core/dal/authorization";
import {
  ConflictError,
  EmailMismatchError,
  ForbiddenError,
  ValidationError,
} from "@repo/core/dal/errors";
import { DrizzleProjectRepository } from "@repo/core/dal/project-repository";
import { DrizzleReminderRepository } from "@repo/core/dal/reminder-repository";
import { DrizzleTaskRepository } from "@repo/core/dal/task-repository";
import { DrizzleUserRepository } from "@repo/core/dal/user-repository";
import { createDbConnection, type DbConnection } from "@repo/db/client";
import { reconcileNotifications } from "@repo/core/services/notification-outbox";
import { notificationOutbox, projectInvitations, tasks, users } from "@repo/db/schema";
import { InMemoryEventBus } from "@repo/core/providers/event-bus";
import { InMemoryRateLimiter } from "@repo/core/providers/redis/rate-limiter";
import {
  hashInviteToken,
  INVITE_EXPIRY_MS,
  ProjectInviteService,
} from "@repo/core/services/project-invite-service";
import { ProjectService } from "@repo/core/services/project-service";
import { TaskService } from "@repo/core/services/task-service";

describe("ProjectInviteService — SHA-256 tokens, expiry, atomic single-use acceptance & direct-Turso RBAC", () => {
  let tempDir: string;
  let conn: DbConnection;

  let ownerId: string;
  let inviteeId: string;
  let wrongUserId: string;
  let projectId: string;

  let projectRepo: DrizzleProjectRepository;
  let projectSvc: ProjectService;
  let eventBus: InMemoryEventBus;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), "folio-invite-test-"));
    conn = createDbConnection({ url: `file:${path.join(tempDir, "test.db")}` });
    await migrate(conn.db, {
      migrationsFolder: MIGRATIONS_DIR,
    });
    await conn.enableForeignKeys();

    const inserted = await conn.db
      .insert(users)
      .values([
        { name: "Alice Owner", email: "alice@invite.test", emailVerified: true },
        { name: "Bob Invitee", email: "bob@invite.test", emailVerified: true },
        { name: "Eve Wrong", email: "eve@invite.test", emailVerified: true },
      ])
      .returning();

    ownerId = inserted[0]!.id;
    inviteeId = inserted[1]!.id;
    wrongUserId = inserted[2]!.id;

    projectRepo = new DrizzleProjectRepository(conn.db);
    eventBus = new InMemoryEventBus();

    projectSvc = new ProjectService({
      database: conn.db,
      projects: projectRepo,
      reminders: new DrizzleReminderRepository(conn.db),
      membershipLookup: createDrizzleMembershipLookup(conn.db),
      eventBus,
    });

    const proj = await projectSvc.createProject(ownerId, {
      name: "Security Launch",
    });
    projectId = proj.id;
  });

  afterAll(() => {
    conn.client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("hashes tokens with SHA-256, prevents duplicates, rejects mismatched email, enforces atomic single-use acceptance, and reflects revocations instantaneously via direct Turso lookup", async () => {
    const fixedNow = Date.UTC(2026, 10, 21, 12, 0, 0);
    const lookup = createDrizzleMembershipLookup(conn.db);
    const inviteSvc = new ProjectInviteService({
      database: conn.db,
      projects: projectRepo,
      users: new DrizzleUserRepository(conn.db),
      membershipLookup: lookup,
      rateLimiter: new InMemoryRateLimiter(),
      eventBus,
      now: () => fixedNow,
    });

    // Before acceptance, Bob is rejected directly against Turso
    await expect(
      assertProjectRole(projectId, inviteeId, ["editor"], lookup)
    ).rejects.toBeInstanceOf(ForbiddenError);

    // 1. Create invite -> raw token is NOT persisted; only SHA-256 hash is stored
    const { invitation, invitePath } = await inviteSvc.createInvitation(
      projectId,
      ownerId,
      { email: "bob@invite.test", role: "editor" }
    );
    const rawToken = invitePath.replace("/invite/", "");
    expect(rawToken.length).toBeGreaterThanOrEqual(40);
    expect(invitation.tokenHash).toBe(hashInviteToken(rawToken));
    expect(invitation.tokenHash).not.toBe(rawToken);
    expect(invitation.expiresAt).toBe(fixedNow + INVITE_EXPIRY_MS);
    expect(eventBus.events.at(-1)?.name).toBe("app/project.invited");

    // 2. Duplicate active pending invite for same (projectId, email) is rejected
    await expect(
      inviteSvc.createInvitation(projectId, ownerId, {
        email: "BOB@invite.test",
        role: "viewer",
      })
    ).rejects.toBeInstanceOf(ConflictError);

    // 3. Mismatched authenticated email is rejected with EmailMismatchError
    await expect(
      inviteSvc.acceptInvitation(rawToken, {
        id: wrongUserId,
        email: "eve@invite.test",
        emailVerified: true,
      })
    ).rejects.toBeInstanceOf(EmailMismatchError);

    // 4. Matching authenticated user accepts atomically
    const accepted = await inviteSvc.acceptInvitation(rawToken, {
      id: inviteeId,
      email: "bob@invite.test",
      emailVerified: true,
    });
    expect(accepted).toEqual({
      projectId,
      role: "editor",
      alreadyMember: false,
    });

    // Verify immediate direct-Turso editor authorization succeeds
    const membership = await assertProjectRole(
      projectId,
      inviteeId,
      ["editor"],
      lookup
    );
    expect(membership.role).toBe("editor");

    // 5. Invitation is strictly single-use: status is 'accepted' and replay throws ConflictError
    const [dbInv] = await conn.db
      .select()
      .from(projectInvitations)
      .where(eq(projectInvitations.id, invitation.id));
    expect(dbInv!.status).toBe("accepted");

    await expect(
      inviteSvc.acceptInvitation(rawToken, {
        id: inviteeId,
        email: "bob@invite.test",
        emailVerified: true,
      })
    ).rejects.toBeInstanceOf(ConflictError);

    // 6. Create a task assigned to Bob, then demote & remove Bob -> takes effect instantaneously
    const taskSvc = new TaskService({
      database: conn.db,
      tasks: new DrizzleTaskRepository(conn.db),
      reminders: new DrizzleReminderRepository(conn.db),
      projects: projectRepo,
      membershipLookup: lookup,
      eventBus,
    });
    const { task: assignedTask } = await taskSvc.createTask(ownerId, {
      projectId,
      title: "Assigned to Bob",
      assigneeId: inviteeId,
    });
    expect(assignedTask.assigneeId).toBe(inviteeId);

    await projectSvc.updateMemberRole(projectId, ownerId, inviteeId, "viewer");
    await expect(
      assertProjectRole(projectId, inviteeId, ["editor"], lookup)
    ).rejects.toBeInstanceOf(ForbiddenError);

    await projectSvc.removeMember(projectId, ownerId, inviteeId);
    await expect(
      assertProjectRole(
        projectId,
        inviteeId,
        ["owner", "editor", "viewer"],
        lookup
      )
    ).rejects.toBeInstanceOf(ForbiddenError);

    const [afterRemovalTask] = await conn.db
      .select()
      .from(tasks)
      .where(eq(tasks.id, assignedTask.id));
    expect(afterRemovalTask!.assigneeId).toBeNull();
  });

  it("rejects invitations older than 7 days and marks them expired", async () => {
    let clock = Date.UTC(2026, 10, 1, 0, 0, 0);
    const lookup = createDrizzleMembershipLookup(conn.db);
    const inviteSvc = new ProjectInviteService({
      database: conn.db,
      projects: projectRepo,
      users: new DrizzleUserRepository(conn.db),
      membershipLookup: lookup,
      rateLimiter: new InMemoryRateLimiter(),
      eventBus,
      now: () => clock,
    });

    const { invitePath } = await inviteSvc.createInvitation(
      projectId,
      ownerId,
      { email: "eve@invite.test", role: "viewer" }
    );
    const rawToken = invitePath.replace("/invite/", "");

    // Advance clock past 7-day expiry
    clock += INVITE_EXPIRY_MS + 1_000;

    const preview = await inviteSvc.previewInvitationByToken(rawToken);
    expect(preview.status).toBe("expired");

    await expect(
      inviteSvc.acceptInvitation(rawToken, {
        id: wrongUserId,
        email: "eve@invite.test",
        emailVerified: true,
      })
    ).rejects.toBeInstanceOf(ValidationError);
  });
  it("keeps a recoverable encrypted event when the bus is offline and scopes bell links to the verified recipient", async () => {
    const nowMs = Date.now() - 75_000;
    const svc = new ProjectInviteService({
      now: () => nowMs,
      database: conn.db,
      projects: projectRepo,
      users: new DrizzleUserRepository(conn.db),
      rateLimiter: new InMemoryRateLimiter(),
      eventBus: {
        async emit() {
          throw new Error("offline");
        },
      },
    });
    const invite = await svc.createInvitation(projectId, ownerId, {
      email: "offline@invite.test",
      role: "viewer",
    });
    const [queued] = await conn.db.select().from(notificationOutbox);
    expect(queued?.id).toBe(`project-invite-${invite.invitation.id}`);
    expect(queued?.createdAt).toBe(nowMs);
    expect(queued?.envelope).not.toContain(invite.invitePath);
    await conn.db
      .insert(notificationOutbox)
      .values({
        id: "unreadable-test",
        actorId: ownerId,
        envelope: "corrupt",
        createdAt: 1,
      });
    const bus = new InMemoryEventBus();
    expect(await reconcileNotifications(conn.db, bus, { cutoff: Date.now() })).toEqual({
      delivered: 1,
      unreadable: 1,
      next: null,
    });
    expect(await reconcileNotifications(conn.db, bus, { cutoff: Date.now() })).toEqual({
      delivered: 0,
      unreadable: 0,
      next: null,
    });
    expect(
      await conn.db.select({ id: notificationOutbox.id }).from(notificationOutbox)
    ).toEqual([{ id: "unreadable-test" }]);
    expect(bus.events[0]).toMatchObject({
      id: queued!.id,
      data: { invitationId: invite.invitation.id },
    });
    const link = `account.${invite.invitation.id}`;
    const find = vi.spyOn(projectRepo, "findRecipientInvitation");
    try {
      expect(await svc.previewInvitationByToken(link)).toEqual({ status: "sign_in_required" });
      expect(await svc.previewInvitationByToken("account.unknown-id")).toEqual({ status: "sign_in_required" });
      expect(await svc.previewInvitationByToken("account.")).toEqual({ status: "not_found" });
      await expect(svc.acceptInvitation("account.", { id: ownerId, email: "offline@invite.test", emailVerified: true })).rejects.toThrow("Invitation not found");
      expect(find).not.toHaveBeenCalled();
    } finally {
      find.mockRestore();
    }
    expect(
      (await svc.previewInvitationByToken(link, "offline@invite.test", true)).status
    ).toBe("valid");
    expect(
      (await svc.previewInvitationByToken(link, "offline@invite.test", false)).status
    ).toBe("not_found");
    expect(
      (await svc.previewInvitationByToken(link, "other@invite.test", true)).status
    ).toBe("not_found");
  });

});
