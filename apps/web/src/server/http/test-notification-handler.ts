import { NextResponse } from "next/server";
import { requireSession } from "@/server/dal/auth-guard";
import { DalError } from "@repo/core/dal/errors";
import { notificationService } from "@repo/core/services/notification-service";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
};

export async function handleTestNotificationPost(): Promise<Response> {
  try {
    const { user } = await requireSession();
    const results = await notificationService.sendTestReminder(
      user.id,
      user.timezone || "UTC"
    );
    return NextResponse.json(
      { ok: true, data: { results } },
      { status: 200, headers: NO_STORE_HEADERS }
    );
  } catch (error) {
    if (error instanceof DalError) {
      return NextResponse.json(
        { ok: false, error: { code: error.code, message: error.message } },
        { status: error.statusCode, headers: NO_STORE_HEADERS }
      );
    }
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "Unable to dispatch test reminder.",
        },
      },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}
