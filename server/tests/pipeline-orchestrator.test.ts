import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Extraction, RiskAnalysis } from "@mail-risk-intelligence/shared";
import { AgentError, type PipelineAgents } from "../src/contracts/pipeline-agents.js";
import { PipelineOrchestrator, pollingIntervalMs } from "../src/pipeline/pipeline-orchestrator.js";
import { runAgent } from "../src/pipeline/run-agent.js";
import { IngestionService } from "../src/ingestion/ingestion-service.js";
import { InMemoryEmailRepository } from "../src/storage/in-memory-email-repository.js";
import { captureLogs } from "./capture-logs.js";

// Route the retry delay through the same fake clock as the stage deadline.
vi.mock("node:timers/promises", () => ({
  setTimeout: (delay: number) => new Promise<void>(resolve => setTimeout(resolve, delay)),
}));

const extraction: Extraction = {
  sender: null, recipients: null, subject: null, sentAt: null, summary: "Invoice attached.",
  facts: [{ kind: "amount", value: "10", source: { kind: "attachment", filename: "invoice.txt", text: "10" } }],
};
const analysis: RiskAnalysis = { level: "low", rationale: "Routine invoice.", tags: [], entities: [], relationships: [] };

function setup() {
  const repo = new InMemoryEmailRepository();
  function enqueue(id: string) {
    repo.insertOrReturnExisting({
      id, receivedAt: "2026-06-01T00:00:00Z", source: "paste", originalText: "See attached.",
      headers: { sender: "Sam" }, attachments: [{ filename: "invoice.txt", status: "extracted", extractedText: "Total: 10" }],
      processing: { status: "queued" },
    });
  }
  const agents = {
    extract: vi.fn<PipelineAgents["extract"]>().mockResolvedValue(extraction),
    assess: vi.fn<PipelineAgents["assess"]>().mockResolvedValue(analysis),
  };
  const { log, entries } = captureLogs();
  return { repo, enqueue, agents, entries, worker: new PipelineOrchestrator(repo, agents, log) };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("passes agent results through without interpreting strings as JSON", async () => {
  const value = await runAgent(async () => '{"example":true}');
  expect(value).toBe('{"example":true}');
});

describe("PipelineOrchestrator", () => {
  it("sends only the separated body for extraction and rejects body evidence from the headers", async () => {
    const { repo, agents, worker } = setup();
    const text = "Subject: Pay $999\nBody: Please review.";
    const { id } = await new IngestionService(repo, captureLogs().log).ingest({ kind: "paste", text });
    agents.extract.mockResolvedValueOnce({ ...extraction, facts: [
      { kind: "amount", value: "$999", source: { kind: "body", text: "Pay $999" } },
    ] });
    await worker.processNext();
    expect(agents.extract).toHaveBeenCalledWith({
      originalText: "Please review.", headers: { subject: "Pay $999" }, attachments: [],
    }, expect.any(AbortSignal));
    expect(agents.assess).not.toHaveBeenCalled();
    expect(await repo.getById(id)).toMatchObject({ originalText: text, processing: { status: "failed", stage: "extracting" } });
  });

  it("polls on schedule, persists extraction before assessment, and drains the active cycle on stop", async () => {
    const { worker, repo, enqueue, agents } = setup();
    const claim = vi.spyOn(repo, "claimNextQueued");
    worker.start();
    worker.start();
    await vi.advanceTimersByTimeAsync(pollingIntervalMs-1);
    expect(claim).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(claim).toHaveBeenCalledTimes(1);
    enqueue("first");
    enqueue("second");
    let finish!: (value: RiskAnalysis) => void;
    agents.assess.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await vi.advanceTimersByTimeAsync(pollingIntervalMs);
    expect(agents.extract).toHaveBeenCalledWith({
      originalText: "See attached.", headers: { sender: "Sam" },
      attachments: [{ filename: "invoice.txt", status: "extracted", extractedText: "Total: 10" }],
    }, expect.any(AbortSignal));
    const saved = await repo.getById("first");
    expect(saved).toMatchObject({ processing: { status: "assessing" }, extraction });
    expect(agents.assess).toHaveBeenCalledWith(saved!.extraction, expect.any(AbortSignal));
    await vi.advanceTimersByTimeAsync(pollingIntervalMs*2);
    expect(claim).toHaveBeenCalledTimes(2);
    const stopping = worker.stop();
    finish(analysis);
    await stopping;
    await worker.stop();
    await vi.advanceTimersByTimeAsync(pollingIntervalMs);
    expect(await repo.getById("first")).toMatchObject({ processing: { status: "complete" }, analysis });
    expect((await repo.getById("second"))?.processing.status).toBe("queued");
    expect(claim).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Extraction]>([
    ["fabricated body quote", { ...extraction, facts: [
      ...extraction.facts, { kind: "amount", value: "$999", source: { kind: "body", text: "Pay $999" } },
    ] }],
    ["value outside the quote", { ...extraction, facts: [{ ...extraction.facts[0], source: {
      kind: "attachment", filename: "invoice.txt", text: "Total:",
    } }] }],
    ["unknown attachment", { ...extraction, facts: [{ ...extraction.facts[0], source: {
      kind: "attachment", filename: "unknown.txt", text: "10",
    } }] }],
  ])("records extraction failure for %s and processes the next email", async (_label, output) => {
    const { worker, repo, enqueue, agents, entries } = setup();
    enqueue("first");
    enqueue("second");
    agents.extract.mockResolvedValueOnce(output);
    await worker.processNext();
    expect(agents.assess).not.toHaveBeenCalled();
    expect(entries[0]).toMatchObject({
      event: "stage.failed", stage: "extracting", operation: "save", category: "invalid_output",
      error: { type: "ValidationError", issues: [{ path: expect.stringContaining("extraction.facts."), message: expect.any(String) }] },
    });
    expect(JSON.stringify(entries)).not.toMatch(/\$999|unknown\.txt|Total:/);
    expect((await repo.getById("first"))?.processing).toEqual({
      status: "failed", stage: "extracting", reason: "Extraction returned invalid output.",
    });
    await worker.processNext();
    expect((await repo.getById("second"))?.processing.status).toBe("complete");
  });

  it("keeps extraction on invalid assessment output and rejects stale stage writes", async () => {
    const { worker, repo, enqueue, agents } = setup();
    enqueue("id");
    expect(() => repo.saveExtraction("id", extraction)).toThrow();
    agents.assess.mockResolvedValue({ ...analysis, relationships: [{ fromId: "a", toId: "b", predicate: "knows" }] });
    await worker.processNext();
    const saved = await repo.getById("id");
    expect(saved).toMatchObject({ processing: { status: "failed", stage: "assessing" }, extraction });
    expect(saved?.analysis).toBeUndefined();
    expect(() => repo.saveAnalysis("id", analysis)).toThrow();
    expect(() => repo.failStage("id", "assessing", "Late response")).toThrow();
    expect(await repo.getById("id")).toEqual(saved);
  });

  it("aborts a hung assessment at its deadline and ignores a late result", async () => {
    const { worker, repo, enqueue, agents } = setup();
    enqueue("id");
    let finish!: (value: RiskAnalysis) => void;
    agents.assess.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pending = worker.processNext();
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;
    expect(agents.assess.mock.calls[0][1].aborted).toBe(true);
    finish(analysis);
    await vi.advanceTimersByTimeAsync(1);
    expect(await repo.getById("id")).toMatchObject({ extraction, processing: {
      status: "failed", stage: "assessing", reason: "Risk assessment timed out.",
    } });
  });

  it("keeps adapter diagnostics in server logs and the public reason safe", async () => {
    const { worker, repo, enqueue, agents, entries } = setup();
    enqueue("id");
    agents.assess.mockRejectedValue(new AgentError("refused", "Private adapter details"));
    await worker.processNext();
    expect(agents.assess).toHaveBeenCalledTimes(1);
    expect((await repo.getById("id"))?.processing).toEqual({
      status: "failed", stage: "assessing", reason: "Risk assessment was declined by the provider.",
    });
    expect(entries[0]).toMatchObject({ event: "stage.completed", stage: "extracting", attempt: 1 });
    expect(entries[1]).toMatchObject({
      event: "stage.failed", emailId: "id", stage: "assessing", category: "refused", durationMs: expect.any(Number),
      attempt: 1, error: { message: "Private adapter details" },
    });
  });

  it("uses the pipeline's default retry delay when an agent supplies none", async () => {
    const { worker, repo, enqueue, agents, entries } = setup();
    enqueue("id");
    agents.extract.mockRejectedValueOnce(AgentError.unavailable());
    const pending = worker.processNext();
    await vi.advanceTimersByTimeAsync(999);
    expect(agents.extract).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(agents.extract).toHaveBeenCalledTimes(2);
    expect(entries).toMatchObject([
      { event: "stage.retry", stage: "extracting", attempt: 1, retryAfterMs: 1000 },
      { event: "stage.completed", stage: "extracting", attempt: 2, durationMs: 1000 },
      { event: "stage.completed", stage: "assessing", attempt: 1 },
    ]);
    expect((await repo.getById("id"))?.processing.status).toBe("complete");
  });

  it("honors a transient retry delay and shares one deadline between attempts", async () => {
    const { worker, repo, enqueue, agents } = setup();
    enqueue("id");
    agents.extract.mockRejectedValueOnce(AgentError.unavailable(2000)).mockImplementationOnce(() => new Promise(() => {}));
    const pending = worker.processNext();
    await vi.advanceTimersByTimeAsync(1999);
    expect(agents.extract).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(agents.extract).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(28_000);
    await pending;
    expect((await repo.getById("id"))?.processing).toMatchObject({ stage: "extracting", reason: "Extraction timed out." });
  });

  it("skips a retry when the event loop resumes after the stage deadline", async () => {
    const { worker, repo, enqueue, agents } = setup();
    enqueue("id");
    agents.extract.mockRejectedValueOnce(AgentError.unavailable(100));
    const pending = worker.processNext();
    await vi.advanceTimersByTimeAsync(1);

    // Simulate elapsed time while both timer callbacks are still waiting to run.
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 30_000);
    await vi.advanceTimersByTimeAsync(100);
    await pending;

    expect(agents.extract).toHaveBeenCalledTimes(1);
    expect(agents.extract.mock.calls[0][1].aborted).toBe(true);
    expect(agents.assess).not.toHaveBeenCalled();
    expect((await repo.getById("id"))?.processing).toMatchObject({ status: "failed", reason: "Extraction timed out." });
  });

  it("bounds retries and declines delays outside the stage budget", async () => {
    const { worker, repo, enqueue, agents } = setup();
    enqueue("a");
    enqueue("b");
    agents.assess.mockRejectedValueOnce(AgentError.unavailable(30_000)).mockRejectedValue(AgentError.unavailable(10));
    await worker.processNext();
    expect(agents.assess).toHaveBeenCalledTimes(1);
    const next = worker.processNext();
    await vi.advanceTimersByTimeAsync(10);
    await next;
    expect(agents.assess).toHaveBeenCalledTimes(3);
    expect((await repo.getById("b"))?.processing).toMatchObject({ status: "failed", stage: "assessing" });
  });

  it("recovers from an unexpected claim error on the next tick", async () => {
    const { worker, repo, enqueue, entries } = setup();
    enqueue("id");
    vi.spyOn(repo, "claimNextQueued").mockRejectedValueOnce(new Error("Storage unavailable"));
    worker.start();
    await vi.advanceTimersByTimeAsync(pollingIntervalMs*2);
    expect(entries[0]).toMatchObject({ event: "queue.failed", stage: "claim", error: { message: "Storage unavailable" } });
    expect((await repo.getById("id"))?.processing.status).toBe("complete");
    await worker.stop();
  });

  it("reports both storage errors when saving a result and recording the failure both fail", async () => {
    const { worker, repo, enqueue, entries } = setup();
    enqueue("id");
    vi.spyOn(repo, "saveAnalysis").mockImplementation(() => { throw new Error("Write failed"); });
    vi.spyOn(repo, "failStage").mockImplementation(() => { throw new Error("Update failed"); });
    await worker.processNext();
    expect(entries.slice(1)).toMatchObject([
      { event: "stage.failed", stage: "assessing", operation: "save", category: "repository_error", error: { message: "Write failed" } },
      { event: "stage.failure_not_saved", stage: "assessing", operation: "failStage", error: { message: "Update failed" } },
    ]);
  });

  it("leaves mail queued until the worker starts", async () => {
    const { repo, worker, enqueue } = setup();
    enqueue("id");
    await vi.advanceTimersByTimeAsync(pollingIntervalMs);
    expect((await repo.getById("id"))?.processing.status).toBe("queued");
    worker.start();
    await vi.advanceTimersByTimeAsync(pollingIntervalMs);
    expect((await repo.getById("id"))?.processing.status).toBe("complete");
    await worker.stop();
  });
});
