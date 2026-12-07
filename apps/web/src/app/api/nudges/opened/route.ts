import { NextResponse, type NextRequest } from "next/server";
import { markNudgeOpenedSchema } from "@repo/contracts";
import { DalError } from "@repo/core/dal/errors";
import { systemNudgeService } from "@repo/core/services/system-nudge-service";
import { requireSession } from "@/server/dal/auth-guard";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
};

export async function POST(request: NextRequest) {
  try {
    const { user } = await requireSession();
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json(
        { ok: false, error: "Invalid JSON body." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const parsed = markNudgeOpenedSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { ok: false, error: "Invalid nudge identifier." },
        { status: 400, headers: NO_STORE_HEADERS }
      );
    }

    const outcome = await systemNudgeService.recordNudgeOpened(
      user.id,
      parsed.data.nudgeId
    );

    if (!outcome.owned) {
      return NextResponse.json(
        { ok: false, error: "Nudge record not found." },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(
      { ok: true, attributed: outcome.attributed },
      { headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (error instanceof DalError) {
      return NextResponse.json(
        { ok: false, error: error.message },
        { status: error.statusCode, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      { ok: false, error: "Unable to record nudge attribution." },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
