import { pino, type DestinationStream } from "pino";
import pretty from "pino-pretty";
import { ZodError } from "zod";
import type { ServerConfig } from "./config.js";
import { AgentError } from "./contracts/pipeline-agents.js";

export type Logger = Pick<pino.Logger, "info" | "warn" | "error">;

export function elapsedMs(start: number) {
  return Math.round(performance.now() - start);
}

function safeText(value: string, secret?: string) {
  const text = secret ? value.replaceAll(secret, "[redacted]") : value;
  return text
    .replace(/\bBearer\s+[^\s,;]+|\bgsk_[\w-]+/gi, "[redacted]")
    .replace(/\b(api[_-]?key|password|token|authorization)["']?\s*[:=]\s*["']?[^\s,;]+/gi, "$1=[redacted]")
    .replace(/[^\s<>@]{1,256}@[^\s<>@]+/g, "[email]")
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .slice(0, 800);
}

// Only serialize diagnostic fields. Library errors can contain requests, headers and complete documents.
function describeError(error: unknown, secret?: string, depth = 0): Record<string, unknown> {
  if (!(error instanceof Error)) return { type: "UnknownError", message: "A non-Error value was thrown." };
  const clean = (value: string) => safeText(value, secret);
  if (error instanceof ZodError) {
    return {
      type: "ValidationError", message: "Data failed schema validation.",
      issues: error.issues.slice(0, 5).map(issue => ({
        path: clean(issue.path.join(".")), code: issue.code,
        message: issue.code === "unrecognized_keys" ? "Unexpected fields." : clean(issue.message),
      })),
    };
  }

  const provider = error instanceof AgentError ? error.provider : undefined;
  return {
    type: clean(error.name),
    code: "code" in error && typeof error.code === "string" ? clean(error.code) : undefined,
    // JSON.parse errors may quote the original document.
    message: error instanceof SyntaxError ? "Invalid syntax" + (error.message.match(/ at position \d+/)?.[0] ?? "") : clean(error.message),
    provider: provider && {
      name: clean(provider.name), status: provider.status,
      requestId: provider.requestId && clean(provider.requestId),
      code: provider.code && clean(provider.code), type: provider.type && clean(provider.type),
      message: provider.message && clean(provider.message),
    },
    cause: error.cause && depth < 2 ? describeError(error.cause, secret, depth + 1) : undefined,
    location: error.stack?.split("\n").filter(line => /^    at /.test(line)).slice(0, 3).map(line => clean(line.trim())),
  };
}

export function createLogger(config: Pick<ServerConfig, "logFormat" | "groq" | "logLevel"> = {}, destination?: DestinationStream): Logger {
  const output = destination ?? (config.logFormat === "json" ? process.stdout : pretty({
    sync: true, singleLine: true, colorize: Boolean(process.stdout.isTTY), translateTime: "SYS:standard",
  }));
  return pino({
    base: null,
    level: config.logLevel ?? "info",
    timestamp: pino.stdTimeFunctions.isoTime,
    serializers: { error: error => describeError(error, config.groq?.key) },
    redact: { paths: ["req", "res", "body", "headers", "originalText", "attachments", "key", "authorization"], remove: true },
  }, output);
}
