import { once } from "node:events";
import { relative } from "node:path";
import { bootstrap } from "./bootstrap.js";
import { loadConfig, type ServerConfig } from "./config.js";
import { createLogger, elapsedMs, type Logger } from "./logger.js";

export async function startServer(config: ServerConfig, log = createLogger(config)) {
  const { app, initializer, pipeline } = bootstrap(config, log);
  const start = performance.now();
  const summary = await initializer.initialize(config.seedMailboxPath);
  log.info({ event: "seed.summary", stage: "seed", durationMs: elapsedMs(start), ...summary }, "Seed import finished.");

  const server = app.listen(config.port);
  await once(server, "listening");
  if (pipeline) pipeline.start();
  else log.info({ event: "pipeline.idle", stage: "startup" }, "Configure GROQ_API_KEY and GROQ_MODEL to process queued emails.");
  const address = server.address();
  if (address && typeof address !== "string") {
    log.info({ event: "server.listening", stage: "startup", port: address.port }, `API listening on port ${address.port}.`);
  }

  async function stop() {
    const closed = once(server, "close");
    server.close();
    await Promise.all([closed, pipeline?.stop()]);
  }
  return { server, stop };
}

async function main(config: ServerConfig, log: Logger) {
  const { stop } = await startServer(config, log);

  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    try {
      await stop();
      log.info({ event: "server.stopped", stage: "shutdown" }, "HTTP server and pipeline stopped.");
    } catch (error) {
      log.error({ event: "server.failed", stage: "shutdown", category: "shutdown_error", error }, "Server shutdown failed.");
      process.exitCode = 1;
    }
  }
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

if (process.argv[1] && relative(process.argv[1], import.meta.filename) === "") {
  let log: Logger | undefined;
  try {
    const config = loadConfig();
    log = createLogger(config);
    await main(config, log);
  } catch (error) {
    if (log) log.error({ event: "server.failed", stage: "startup", category: "startup_error", error }, "Server startup failed.");
    else createLogger().error({ event: "server.failed", stage: "configuration", category: "configuration", error },
      "Could not load server configuration.");
    process.exitCode = 1;
  }
}
