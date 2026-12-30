import { extractionSchema, riskAnalysisSchema } from "@mail-risk-intelligence/shared";
import { AgentError, type AgentErrorCode, type PipelineAgents, type ProcessingStage } from "../contracts/pipeline-agents.js";
import type { EmailRepository } from "../storage/email-repository.js";
import { runAgent } from "./run-agent.js";

export const pollingIntervalMs = 10_000;

type PipelineRepository = Pick<EmailRepository, "claimNextQueued" | "saveExtraction" | "saveAnalysis" | "failStage">;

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
  if (error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError")) {
    return "invalid_output";
  }
  return "stage_error";
}

export class PipelineOrchestrator {
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;

  constructor(private readonly repository: PipelineRepository, private readonly agents: PipelineAgents) {}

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

    this.active = this.processRecord()
      .catch(logRepositoryError)
      .finally(() => { this.active = undefined; });
    return this.active;
  }

  private async processRecord(): Promise<void> {
    const record = await this.repository.claimNextQueued();
    if (!record) return;

    const { id, headers, attachments } = record;
    const originalText = record.originalText.slice(record.bodyStart);
    let stage: ProcessingStage = "extracting";
    try {
      const rawExtraction = await runAgent(signal => this.agents.extract({ originalText, headers, attachments }, signal));
      const extraction = this.repository.saveExtraction(id, extractionSchema.parse(rawExtraction));
      stage = "assessing";
      const rawAnalysis = await runAgent(signal => this.agents.assess(extraction, signal));
      this.repository.saveAnalysis(id, riskAnalysisSchema.parse(rawAnalysis));
    } catch (error) {
      const category = failureCategory(error);
      const name = stage === "extracting" ? "Extraction" : "Risk assessment";
      console.error("Email processing failed.", { id, stage, category });
      this.repository.failStage(id, stage, `${name} ${failureReasons[category]}.`);
    }
  }
}

function logRepositoryError(error: unknown) {
  console.error("Pipeline repository operation failed.", {
    category: "repository_error",
    errorType: error instanceof Error ? error.name : "unknown",
  });
}
