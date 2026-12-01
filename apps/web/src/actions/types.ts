import {
  DalError,
  SecretScanBlockedError,
  SecretScanWarningAckRequiredError,
} from "@repo/core/dal/errors";
import type { SecretScanFinding } from "@repo/core/domain/operations/secret-scanner";

export interface ActionErrorPayload {
  code: string;
  message: string;
  fieldErrors?: Record<string, string[]>;
  secretFindings?: SecretScanFinding[];
  secretWarnings?: SecretScanFinding[];
}

export type ActionResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ActionErrorPayload };

export function actionOk<T>(data: T): ActionResult<T> {
  return { ok: true, data };
}

export function actionErr<T = never>(
  code: string,
  message: string,
  fieldErrors?: Record<string, string[]>,
  secretFindings?: SecretScanFinding[],
  secretWarnings?: SecretScanFinding[]
): ActionResult<T> {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(fieldErrors ? { fieldErrors } : {}),
      ...(secretFindings ? { secretFindings } : {}),
      ...(secretWarnings ? { secretWarnings } : {}),
    },
  };
}

export function mapErrorToActionResult<T = never>(
  error: unknown
): ActionResult<T> {
  if (error instanceof SecretScanBlockedError) {
    return actionErr(error.code, error.message, undefined, error.findings);
  }
  if (error instanceof SecretScanWarningAckRequiredError) {
    return actionErr(
      error.code,
      error.message,
      undefined,
      undefined,
      error.warnings
    );
  }
  if (error instanceof DalError) {
    return actionErr(error.code, error.message);
  }
  return actionErr("INTERNAL_ERROR", "An unexpected error occurred.");
}
