import { describe, expect, it, vi } from "vitest";
import { createInngestDevelopmentTransport } from "../../inngest-client";

describe("Inngest local event transport", () => {
  it("backs off on connection failure, preserves non-event requests, and sends again after recovery", async () => {
    let now = 1_000;
    const refused = Object.assign(new TypeError("Unable to connect"), { code: "ECONNREFUSED" });
    const request = vi.fn()
      .mockRejectedValueOnce(refused)
      .mockResolvedValueOnce(new Response("dashboard"))
      .mockResolvedValueOnce(new Response("accepted"));
    const transport = createInngestDevelopmentTransport(Object.assign(request, fetch), () => now);
    const eventUrl = "http://localhost:8288/e/NO_EVENT_KEY_SET";
    const event = { method: "POST", body: "[]" };
    await expect(transport.fetchEvents(eventUrl, event)).rejects.toThrow("bun run dev:inngest");
    expect(() => transport.assertAvailable()).toThrow("development server is unreachable");
    await expect(transport.fetchEvents(eventUrl, event)).rejects.toThrow("development server is unreachable");
    expect(request).toHaveBeenCalledTimes(1);
    expect(await (await transport.fetchEvents("http://localhost:8288/")).text()).toBe("dashboard");
    now += 5_000;
    expect(() => transport.assertAvailable()).not.toThrow();
    expect(await (await transport.fetchEvents(eventUrl, event)).text()).toBe("accepted");
    expect(request).toHaveBeenLastCalledWith(eventUrl, event);
  });
});
