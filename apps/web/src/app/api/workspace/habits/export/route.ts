import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireSession } from "@/server/dal/auth-guard";
import { UnauthorizedError } from "@repo/core/dal/errors";
import { habitService } from "@repo/core/services/habit-service";

const exportQuerySchema = z.object({
  format: z.enum(["xlsx", "csv"]).default("xlsx"),
  scope: z.enum(["all", "year", "month"]).default("all"),
  year: z
    .string()
    .regex(/^\d{4}$/, "Year must be YYYY")
    .optional(),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month must be YYYY-MM")
    .optional(),
  csvLayout: z.enum(["history", "matrix", "catalog"]).default("history"),
  includeAnalytics: z
    .enum(["0", "1", "true", "false"])
    .optional()
    .transform((v) => v !== "0" && v !== "false"),
  includeCharts: z
    .enum(["0", "1", "true", "false"])
    .optional()
    .transform((v) => v !== "0" && v !== "false"),
});

export async function GET(request: NextRequest) {
  try {
    const { user } = await requireSession();
    const sp = request.nextUrl.searchParams;

    const parsed = exportQuerySchema.safeParse({
      format: sp.get("format") ?? undefined,
      scope: sp.get("scope") ?? undefined,
      year: sp.get("year") ?? undefined,
      month: sp.get("month") ?? undefined,
      csvLayout: sp.get("csvLayout") ?? undefined,
      includeAnalytics: sp.get("includeAnalytics") ?? undefined,
      includeCharts: sp.get("includeCharts") ?? undefined,
    });

    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "VALIDATION_ERROR",
            message:
              parsed.error.issues[0]?.message ?? "Invalid habit export options.",
          },
        },
        {
          status: 400,
          headers: { "Cache-Control": "private, no-store" },
        }
      );
    }

    const exported = await habitService.exportHabits(
      user.id,
      user.timezone || "UTC",
      parsed.data
    );

    const safeFilename = exported.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const responseBody = Buffer.from(exported.bytes);

    return new NextResponse(responseBody, {
      status: 200,
      headers: {
        "Content-Type": exported.contentType,
        "Content-Disposition": `attachment; filename="${safeFilename}"`,
        "Content-Length": String(responseBody.byteLength),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Folio-Export-Months": String(exported.monthsExported.length),
        "X-Folio-Export-Logs": String(exported.logCount),
      },
    });
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return NextResponse.json(
        {
          ok: false,
          error: { code: "UNAUTHORIZED", message: "Sign in to export habits." },
        },
        {
          status: 401,
          headers: { "Cache-Control": "private, no-store" },
        }
      );
    }
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "EXPORT_FAILED",
          message: "Unable to build habit export right now.",
        },
      },
      {
        status: 500,
        headers: { "Cache-Control": "private, no-store" },
      }
    );
  }
}
