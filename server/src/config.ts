import type { LevelWithSilent } from "pino";

export interface GroqConfig {
  key: string;
  model: string;
}

export interface ServerConfig {
  port: number;
  logFormat?: "pretty" | "json";
  logLevel?: LevelWithSilent;
  seedMailboxPath?: string;
  groq?: GroqConfig;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const port = env.PORT?.trim() ?? "3000";
  if (!/^\d+$/.test(port) || Number(port) > 65535) {
    throw new Error("PORT must be an integer from 0 to 65535.");
  }

  const key = env.GROQ_API_KEY?.trim();
  const model = env.GROQ_MODEL?.trim();
  const logFormat = env.LOG_FORMAT?.trim() || (env.NODE_ENV === "production" ? "json" : "pretty");
  if (logFormat !== "pretty" && logFormat !== "json") throw new Error("LOG_FORMAT must be pretty or json.");
  const logLevel = env.LOG_LEVEL?.trim().toLowerCase() || "info";
  if (logLevel !== "info" && logLevel !== "warn" && logLevel !== "error" && logLevel !== "silent") {
    throw new Error("LOG_LEVEL must be info, warn, error or silent.");
  }
  return {
    port: Number(port),
    logFormat,
    logLevel,
    seedMailboxPath: env.SEED_MAILBOX_PATH?.trim() || undefined,
    groq: key && model ? { key, model } : undefined,
  };
}
