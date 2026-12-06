import { isLoopbackHost, parseHttpOrigin } from "@/lib/loopback-url";

const allowedRequests: Record<string, RegExp> = {
  GET: /^v1\/(?:preferences|threads(?:\/[\w-]{1,128})?)$/,
  POST: /^v1\/(?:chat|preferences|proposals\/[\w-]{1,128}\/(?:execute|reject)|actions\/[\w-]{1,128}\/undo)$/,
  DELETE: /^v1\/threads\/[\w-]{1,128}$/,
};
const privateHeaders = { "cache-control": "private, no-store, no-transform" };

export async function handleLocalAgentRequest(
  request: Request,
  segments: readonly string[],
  configuredOrigin = process.env.AGENT_API_INTERNAL_URL?.trim() || process.env.NEXT_PUBLIC_AGENT_API_URL?.trim() || "http://localhost:4000",
  send = fetch,
): Promise<Response> {
  const path = segments.join("/");
  const browserUrl = new URL(request.url);
  const origin = parseHttpOrigin(configuredOrigin);
  if (process.env.VERCEL === "1" || !isLoopbackHost(browserUrl.hostname) ||
      !origin || !isLoopbackHost(origin.hostname) || !allowedRequests[request.method]?.test(path)) {
    return Response.json({ error: "Agent route not found." }, { status: 404, headers: privateHeaders });
  }
  const bearer = request.headers.get("authorization");
  if (!bearer) return Response.json({ error: "Agent authentication required." }, { status: 401, headers: privateHeaders });

  const headers = new Headers({ authorization: bearer });
  const contentType = request.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  try {
    const response = await send(new URL(path, origin), {
      method: request.method, headers,
      ...(request.body ? { body: request.body, duplex: "half" } : {}),
      redirect: "error", cache: "no-store", signal: request.signal,
    });
    const forwarded = new Headers(privateHeaders);
    for (const name of ["content-type", "x-vercel-ai-ui-message-stream", "x-agent-thread-id", "x-accel-buffering", "retry-after"]) {
      const value = response.headers.get(name);
      if (value) forwarded.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers: forwarded });
  } catch {
    return Response.json({ error: "The local Panda runtime could not be reached. Check that agent-api is running." },
      { status: 502, headers: privateHeaders });
  }
}
