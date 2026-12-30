import type { ApiErrorCode } from "@mail-risk-intelligence/shared";

/** Only use a public, user-safe message here. Keep original diagnostics in cause. */
export class ApplicationError extends Error {
  constructor(readonly code: ApiErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ApplicationError";
  }
}
