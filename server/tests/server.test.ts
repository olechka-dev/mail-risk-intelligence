import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { emailPageSchema } from "@mail-risk-intelligence/shared";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { bootstrap } from "../src/bootstrap.js";
import { loadConfig } from "../src/config.js";
import { startServer } from "../src/index.js";
import { pollingIntervalMs } from "../src/pipeline/pipeline-orchestrator.js";
import { captureLogs } from "./capture-logs.js";

const seedMailboxPath = "data/mock_mailbox_data.json";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reads a trimmed configuration once and defaults the port to 3000", () => {
  const env = { GROQ_API_KEY: " key ", GROQ_MODEL: " model ", SEED_MAILBOX_PATH: " mail.json " };
  const config = loadConfig(env);
  env.GROQ_MODEL = "changed";
  expect(config).toEqual({ port: 3000, logFormat: "pretty", logLevel: "info", seedMailboxPath: "mail.json", groq: { key: "key", model: "model" } });
  expect(loadConfig({ PORT: "0" }).port).toBe(0);
  expect(loadConfig({ NODE_ENV: "production" }).logFormat).toBe("json");
  expect(() => loadConfig({ LOG_FORMAT: "invalid" })).toThrow("LOG_FORMAT");
});

it("validates LOG_LEVEL and filters out info events at warn", () => {
  expect(loadConfig({ LOG_LEVEL: " " }).logLevel).toBe("info");
  expect(() => loadConfig({ LOG_LEVEL: "invalid" })).toThrow("LOG_LEVEL");
  const { log, entries } = captureLogs(loadConfig({ LOG_LEVEL: " WARN " }));
  log.info("Routine event");
  log.warn("Retry");
  log.error("Failure");
  expect(entries.map(entry => entry.msg)).toEqual(["Retry", "Failure"]);
});

it.each(["", "-1", "1.5", "65536", "3000abc"])("rejects invalid PORT %j", PORT => {
  expect(() => loadConfig({ PORT })).toThrow("PORT");
});

it("constructs an idle app without seeding, polling or registering signal handlers", async () => {
  const signals = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
  const interval = vi.spyOn(globalThis, "setInterval");
  const { repository, pipeline } = bootstrap({ port: 0, seedMailboxPath, groq: { key: "test", model: "test" } }, captureLogs().log);
  expect(pipeline).toBeDefined();
  expect(await repository.listEmails(0, 10)).toEqual({ items: [], total: 0 });
  expect(interval).not.toHaveBeenCalled();
  expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(signals);
});

it("serves the seeded inbox and graph without running a worker when Groq is unconfigured", async () => {
  const config = loadConfig({ PORT: "0", SEED_MAILBOX_PATH: seedMailboxPath, GROQ_API_KEY: "key", GROQ_MODEL: " " });
  expect(config.groq).toBeUndefined();
  expect(loadConfig({ GROQ_MODEL: "model" }).groq).toBeUndefined();
  const { server, stop } = await startServer(config, captureLogs().log);
  onTestFinished(stop);
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const page = emailPageSchema.parse(await (await fetch(url + "/emails")).json());
  expect(page.items).toHaveLength(10);
  expect(page.items.every(item => item.processingStatus === "queued")).toBe(true);
  expect(await (await fetch(url + "/graph")).json()).toEqual({ nodes: [], edges: [], sourceEmails: [] });
});

it("closes HTTP and waits for the active assessment before finishing shutdown", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const completion = (output: unknown) => Response.json({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }],
  });
  let finish!: (response: Response) => void;
  const fetchMock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(completion({ sender: null, recipients: null, sentAt: null, subject: null, summary: "Test", facts: [] }))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetchMock);
  const { server, stop } = await startServer({ port: 0, seedMailboxPath, groq: { key: "test", model: "test" } }, captureLogs().log);
  onTestFinished(async () => { if (server.listening) await stop(); });
  await vi.advanceTimersByTimeAsync(pollingIntervalMs);
  expect(fetchMock).toHaveBeenCalledTimes(2);
  const closed = once(server, "close");
  const stopped = vi.fn();
  const pending = stop().then(stopped);
  await closed;
  await vi.advanceTimersByTimeAsync(pollingIntervalMs);
  expect(stopped).not.toHaveBeenCalled();
  finish(completion({ level: "none", rationale: "Test", tags: [], entities: [], relationships: [] }));
  await pending;
  expect(stopped).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
