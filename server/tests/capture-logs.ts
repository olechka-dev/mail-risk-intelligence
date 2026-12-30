import type { ServerConfig } from "../src/config.js";
import { createLogger } from "../src/logger.js";

// Exercise the production serializers, including redaction, without intercepting stdout.
export function captureLogs(config: Pick<ServerConfig, "groq" | "logLevel"> = {}) {
  const entries: Record<string, unknown>[] = [];
  const log = createLogger(config, { write(line) { entries.push(JSON.parse(line)); } });
  return { log, entries };
}
