import { pwaDocumentHtml } from "@/lib/pwa-document";

// The browser stores imported scripts with the installed worker, including
// when Cache Storage is unavailable. Worker update checks compare their bytes.
export function GET() {
  return new Response(`self.FOLIO_OFFLINE_HTML = ${JSON.stringify(pwaDocumentHtml("offline"))};`, {
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "no-cache, must-revalidate",
    },
  });
}
