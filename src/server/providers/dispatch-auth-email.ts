import { after } from "next/server";

/** Keep the callback alive after an HTTP response, or await it for a direct auth API call. */
export async function dispatchAuthEmail(
  kind: "verification" | "password_reset",
  send: () => Promise<void>,
  schedule = after
): Promise<void> {
  const deliver = async () => {
    try {
      await send();
    } catch {
      console.error("Auth email delivery failed", { kind });
    }
  };
  try {
    schedule(deliver);
  } catch {
    // Workers and CLI callers have no Next.js request lifecycle.
    await deliver();
  }
}
