import { handleLocalAgentRequest } from "@/server/http/local-agent-proxy";

async function relay(request: Request, { params }: RouteContext<"/api/agent/runtime/[...path]">) {
  return handleLocalAgentRequest(request, (await params).path);
}

export { relay as GET, relay as POST, relay as DELETE };
