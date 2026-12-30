import { once } from "node:events";
import { relative } from "node:path";
import { bootstrap } from "./bootstrap.js";
import { loadConfig, type ServerConfig } from "./config.js";

export async function startServer(config: ServerConfig) {
  const { app, initializer, pipeline } = bootstrap(config);
  const summary = await initializer.initialize(config.seedMailboxPath);
  console.info("Seed ingestion summary:", summary);

  const server = app.listen(config.port);
  await once(server, "listening");
  if (pipeline) pipeline.start();
  else console.info("Pipeline idle: configure GROQ_API_KEY and GROQ_MODEL. Emails remain queued.");

  async function stop() {
    const closed = once(server, "close");
    server.close();
    await Promise.all([closed, pipeline?.stop()]);
  }
  return { server, stop };
}

if (process.argv[1] && relative(process.argv[1], import.meta.filename) === "") {
  const { server, stop } = await startServer(loadConfig());
  const address = server.address();
  if (address && typeof address !== "string") console.info(`API listening on port ${address.port}`);

  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    try {
      await stop();
    } catch (error) {
      console.error("Server shutdown failed.", error);
      process.exitCode = 1;
    }
  }
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
