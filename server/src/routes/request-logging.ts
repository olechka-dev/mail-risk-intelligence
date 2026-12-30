import { randomUUID } from "node:crypto";
import type { ErrorRequestHandler, RequestHandler, Response } from "express";
import type { ApiError, ApiErrorCode } from "@mail-risk-intelligence/shared";
import { ApplicationError } from "../application-error.js";
import { elapsedMs, type Logger } from "../logger.js";

const statusByCode: Record<ApiErrorCode, number> = {
  invalid_input: 400,
  invalid_pagination: 400,
  not_found: 404,
  too_large: 413,
  unsupported_format: 415,
  internal_error: 500,
};

function classify(error: unknown, stage: string): ApplicationError {
  if (error instanceof ApplicationError) return error;
  // Only trust HTTP status hints from the Express parsers, never from downstream services.
  if (stage === "http.parse" && error instanceof Error && "status" in error) {
    switch (error.status) {
      case 400: return error instanceof SyntaxError
        ? new ApplicationError("invalid_input", "Malformed JSON request.", { cause: error })
        : new ApplicationError("invalid_input", "Malformed request.");
      case 413: return new ApplicationError("too_large", "Request exceeds the 1 MiB limit.");
      case 415: return new ApplicationError("unsupported_format", "Unsupported request encoding.");
    }
  }
  return new ApplicationError("internal_error", "The request could not be completed.");
}

function requestFields(response: Response) {
  const { requestId, stage, emailId, start } = response.locals;
  return { requestId, stage, emailId, method: response.req.method, durationMs: elapsedMs(start) };
}

export function requestLogging(log: Logger): RequestHandler {
  return (request, response, next) => {
    response.locals.requestId = randomUUID();
    response.locals.start = performance.now();
    response.set("X-Request-Id", response.locals.requestId);
    response.locals.stage = "http.parse";
    // Skip successful inbox polling so processing events remain easy to find.
    if (request.method === "POST") response.once("finish", () => {
      if (response.statusCode === 202 && response.locals.emailId) log.info({
        event: "http.accepted", ...requestFields(response), status: response.statusCode,
      }, "Email accepted for processing.");
    });
    next();
  };
}

export function errorHandler(log: Logger): ErrorRequestHandler {
  return (error, _request, response, next) => {
    const { code, message, cause } = classify(error, response.locals.stage);
    const status = statusByCode[code];
    const fields = { event: "http.failed", ...requestFields(response), category: code, status };
    if (status >= 500) log.error({ ...fields, error }, `Request failed during ${fields.stage}.`);
    else log.warn({ ...fields, error: cause }, message);
    if (response.headersSent) return next(new Error(message));
    response.status(status).json({ error: { code, message } } satisfies ApiError);
  };
}
