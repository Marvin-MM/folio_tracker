import { NotFoundError, ValidationError } from "@repo/core/dal/errors";
import {
  DrizzleOperationsSocialRepository,
  type OperationsSocialRepository,
} from "@repo/core/dal/operations-social";
import {
  DrizzleUserRepository,
  type UserRepository,
} from "@repo/core/dal/user-repository";
import { db, withDbRetry, type AppDatabase } from "@repo/db";

export interface OperationSocialServiceDeps {
  database?: AppDatabase;
  social?: OperationsSocialRepository;
  users?: UserRepository;
  now?: () => number;
}

export class OperationSocialService {
  private readonly social: OperationsSocialRepository;
  private readonly users: UserRepository;
  private readonly now: () => number;

  constructor(deps: OperationSocialServiceDeps = {}) {
    const database = deps.database ?? db;
    this.social = deps.social ?? new DrizzleOperationsSocialRepository(database);
    this.users = deps.users ?? new DrizzleUserRepository(database);
    this.now = deps.now ?? (() => Date.now());
  }

  async followCreator(
    followerId: string,
    targetUserId: string
  ): Promise<{
    following: true;
    followerCount: number;
    targetHandle: string | null;
    actorHandle: string | null;
  }> {
    if (!followerId || !targetUserId || followerId === targetUserId) {
      throw new ValidationError("You cannot follow your own account.");
    }

    const [target, actor] = await Promise.all([
      this.users.getById(targetUserId),
      this.users.getById(followerId),
    ]);
    if (!target || target.isSuspended) {
      throw new NotFoundError("Creator not found.");
    }

    await withDbRetry(() =>
      this.social.followUser(followerId, targetUserId, this.now())
    );
    const counts = await this.social.getFollowCounts(targetUserId);
    return {
      following: true,
      followerCount: counts.followerCount,
      targetHandle: target.handle,
      actorHandle: actor?.handle ?? null,
    };
  }

  async unfollowCreator(
    followerId: string,
    targetUserId: string
  ): Promise<{
    following: false;
    followerCount: number;
    targetHandle: string | null;
    actorHandle: string | null;
  }> {
    if (!followerId || !targetUserId) {
      throw new ValidationError("Invalid creator ID.");
    }
    const [target, actor] = await Promise.all([
      this.users.getById(targetUserId),
      this.users.getById(followerId),
    ]);
    await withDbRetry(() => this.social.unfollowUser(followerId, targetUserId));
    const counts = await this.social.getFollowCounts(targetUserId);
    return {
      following: false,
      followerCount: counts.followerCount,
      targetHandle: target?.handle ?? null,
      actorHandle: actor?.handle ?? null,
    };
  }

  async isFollowing(followerId: string, targetUserId: string): Promise<boolean> {
    if (!followerId || !targetUserId || followerId === targetUserId) {
      return false;
    }
    return this.social.isFollowing(followerId, targetUserId);
  }
}

export const operationSocialService = new OperationSocialService();
