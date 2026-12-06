import { describe, expect, it, vi } from "vitest";
import { getCanonicalLoopbackUrl } from "@/lib/loopback-url";
import { handleLocalAgentRequest } from "../local-agent-proxy";

describe("loopback auth and agent routing", () => {
  it("preserves the login callback when visiting another loopback alias", () => {
    const request = "http://localhost:3000/login?callbackURL=%2Fapp%2Fsettings";
    expect(getCanonicalLoopbackUrl(request, "127.0.0.1:3000", "http://localhost:3000")?.href).toBe(request);
    expect(getCanonicalLoopbackUrl(request, "localhost:3000", "http://localhost:3000")).toBeNull();
    expect(getCanonicalLoopbackUrl(request, "folio.example", "http://localhost:3000")).toBeNull();
    expect(getCanonicalLoopbackUrl(request, "127.0.0.1:3000", "https://folio.example")).toBeNull();
  });

  it("streams from the current local port with bearer credentials and chat headers", async () => {
    const send = vi.fn<typeof fetch>(async () => new Response("data: hello\n\n", { headers: {
      "Content-Type": "text/event-stream",
      "X-Agent-Thread-Id": "thread-one",
      "X-Vercel-AI-UI-Message-Stream": "v1",
      "Set-Cookie": "agent-cookie=hidden",
    } }));
    const request = new Request("http://localhost:3000/api/agent/runtime/v1/chat", {
      method: "POST", headers: { authorization: "Bearer local-fixture", "content-type": "application/json", cookie: "web-session=hidden" },
      body: "{}",
    });
    const result = await handleLocalAgentRequest(request, ["v1", "chat"], "http://127.0.0.1:4341", send);
    const [url, init] = send.mock.calls[0]!;
    expect(String(url)).toBe("http://127.0.0.1:4341/v1/chat");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer local-fixture");
    expect(new Headers(init?.headers).has("cookie")).toBe(false);
    expect(init?.signal).toBe(request.signal);
    expect(result.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    expect(result.headers.get("x-agent-thread-id")).toBe("thread-one");
    expect(result.headers.has("set-cookie")).toBe(false);
    expect(await result.text()).toBe("data: hello\n\n");
  });

  it("rejects nonlocal hosts, internal paths and missing credentials before an outbound call", async () => {
    const send = vi.fn<typeof fetch>();
    const local = new Request("http://localhost:3000/api/agent/runtime/v1/threads");
    const external = new Request("https://web.example/api/agent/runtime/v1/threads");
    expect((await handleLocalAgentRequest(local, ["v1", "threads"], "https://agent.example", send)).status).toBe(404);
    expect((await handleLocalAgentRequest(external, ["v1", "threads"], "http://localhost:4000", send)).status).toBe(404);
    expect((await handleLocalAgentRequest(local, ["v1", "internal", "index"], "http://localhost:4000", send)).status).toBe(404);
    expect((await handleLocalAgentRequest(local, ["v1", "threads"], "http://localhost:4000", send)).status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });
});
