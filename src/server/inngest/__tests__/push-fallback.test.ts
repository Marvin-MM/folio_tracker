import { StepError } from "inngest";
import { expect, it } from "vitest";
import { exhaustedPushResult } from "../functions/push-fallback";
import { sendProjectInviteFn } from "../functions/send-project-invite";
import { sendHabitCommentNotificationFn } from "../habit-review-digest";
import { sendOperationInviteInAppFn } from "../operation-staleness";

const delivered = { channel: "in_app", delivered: true };
const exhausted = { channel: "web_push", delivered: false, detail: "Push retries exhausted." };

it.each([
  ["project invite", sendProjectInviteFn, {}],
  ["operation invite", sendOperationInviteInAppFn, {}],
  ["step flag", sendOperationInviteInAppFn, { flagId: "test-flag" }],
  ["habit comment", sendHabitCommentNotificationFn, {}],
] as const)("keeps successful channels after the %s push step exhausts retries", async (_, workflow, data) => {
  // Replay the installed SDK's completed step outcomes without executing providers.
  const step = { run: async (id: string) => {
    if (id.endsWith("-push")) throw new StepError(id, { name: "Error", message: "provider failed" });
    return id.endsWith("-email") ? true : delivered;
  } };
  type Context = { step: typeof step; event: { data: Record<string, string> } };
  const handler = workflow as unknown as { fn(ctx: Context): Promise<{ channels: unknown[] }> };
  const result = await handler.fn({ step, event: { data } });
  expect(result.channels).toContainEqual(delivered);
  expect(result.channels).toContainEqual(exhausted);
});

it("propagates errors raised before Inngest has exhausted the step retries", () => {
  const failure = new Error("transport retry");
  expect(() => exhaustedPushResult(failure)).toThrow(failure);
});
