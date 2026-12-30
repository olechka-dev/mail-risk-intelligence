import { randomUUID } from "node:crypto";
import type { RequestHandler, Response } from "express";
import { elapsedMs, type Logger } from "../logger.js";

export function requestFields(response: Response) {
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
