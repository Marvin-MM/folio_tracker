import { pwaDocument } from "@/lib/pwa-document";

export function GET() {
  return pwaDocument("offline");
}
