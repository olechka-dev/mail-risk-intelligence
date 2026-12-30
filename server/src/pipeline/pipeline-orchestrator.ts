import { ZodError } from "zod";
import type { PipelineRepository } from "../contracts/email-repository.js";
import { AgentError, type AgentErrorCode, type PipelineAgents } from "../contracts/pipeline-agents.js";
import type { ProcessingStage } from "../domain/email-processing.js";
import { elapsedMs, type Logger } from "../logger.js";
import { runAgent } from "./run-agent.js";

export const pollingIntervalMs = 10_000;

const failureReasons: Record<AgentErrorCode | "stage_error", string> = {
  invalid_input: "received invalid input",
  invalid_output: "returned invalid output",
  refused: "was declined by the provider",
  truncated: "was truncated",
  configuration: "failed because of the provider configuration",
  provider_error: "was rejected by the provider",
  provider_unavailable: "failed because the provider was unavailable",
  timeout: "timed out",
  stage_error: "could not be completed",
};

function failureCategory(error: unknown) {
  if (error instanceof AgentError) return error.code;
  if (error instanceof ZodError) return "invalid_output";
  return "stage_error";
}

export class PipelineOrchestrator {
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;

  constructor(
    private readonly repository: PipelineRepository,
    private readonly agents: PipelineAgents,
    private readonly log: Logger,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.processNext(); }, pollingIntervalMs);
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.active;
  }

  processNext(): Promise<void> {
    if (this.active) return this.active;

    // The polling timer has no caller to handle an unexpected rejection.
    this.active = this.processRecord()
      .catch(error => {
        this.log.error({ event: "pipeline.failed", stage: "pipeline", category: "internal_error", error },
          "Unexpected failure while processing the queue.");
      })
      .finally(() => { this.active = undefined; });
    return this.active;
  }

  private async processRecord(): Promise<void> {
    const start = performance.now();
    let record;
    try {
      record = await this.repository.claimNextQueued();
    } catch (error) {
      this.log.error({
        event: "queue.failed", stage: "claim", category: "repository_error", durationMs: elapsedMs(start), error,
      }, "Could not claim the next queued email.");
      return;
    }
    if (!record) return;

    const { id, headers, attachments } = record;
    const extraction = await this.runStage(id, "extracting",
      signal => this.agents.extract({ originalText: record.originalText.slice(record.bodyStart), headers, attachments }, signal),
      result => this.repository.saveExtraction(id, result));
    if (!extraction) return;
    await this.runStage(id, "assessing",
      signal => this.agents.assess(extraction, signal),
      result => this.repository.saveAnalysis(id, result));
  }

  private async runStage<T>(
    emailId: string, stage: ProcessingStage, invoke: (signal: AbortSignal) => Promise<T>, save: (result: T) => void,
  ): Promise<T | undefined> {
    const name = stage === "extracting" ? "Extraction" : "Risk assessment";
    const start = performance.now();
    let attempt = 0;
    let operation = "agent";
    const fields = () => ({ emailId, stage, attempt, durationMs: elapsedMs(start) });
    try {
      const result = await runAgent(signal => {
        attempt++;
        return invoke(signal);
      }, (error, retryAfterMs) => {
        this.log.warn({
          event: "stage.retry", ...fields(), operation, category: error.code, retryAfterMs, error,
        }, `${name} provider unavailable. Retrying in ${retryAfterMs} ms.`);
      });
      operation = "save";
      save(result);
      this.log.info({ event: "stage.completed", ...fields() }, `${name} completed and saved.`);
      return result;
    } catch (error) {
      const category = failureCategory(error);
      const reason = `${name} ${failureReasons[category]}.`;
      const storageFailure = operation === "save" && category === "stage_error";
      this.log.error({
        event: "stage.failed", ...fields(), operation, category: storageFailure ? "repository_error" : category, error,
      }, storageFailure ? `Could not save the ${name.toLowerCase()} result.` : reason);
      try {
        this.repository.failStage(emailId, stage, reason);
      } catch (writeError) {
        this.log.error({
          event: "stage.failure_not_saved", ...fields(), operation: "failStage", category: "repository_error", error: writeError,
        }, `Could not record the ${name.toLowerCase()} failure.`);
      }
    }
  }
}
