export interface GroqConfig {
  key: string;
  model: string;
}

export interface ServerConfig {
  port: number;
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
  return {
    port: Number(port),
    seedMailboxPath: env.SEED_MAILBOX_PATH?.trim() || undefined,
    groq: key && model ? { key, model } : undefined,
  };
}
