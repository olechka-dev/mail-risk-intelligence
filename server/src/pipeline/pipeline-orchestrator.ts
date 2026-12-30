import { extractionSchema, riskAnalysisSchema } from "@mail-risk-intelligence/shared";
import { TransientAgentError, type PipelineAgents, type ProcessingStage } from "../contracts/pipeline-agents.js";
import type { EmailRepository } from "../storage/email-repository.js";
import { GroqResponseError } from "../llm/groq-structured.js";
import { ExtractionAgentError } from "./agents/extraction-agent.js";
import { RiskAgentError } from "./agents/risk-agent.js";
import { AgentTimeoutError, runAgent } from "./run-agent.js";

export const pollingIntervalMs = 10_000;

type PipelineRepository = Pick<EmailRepository, "claimNextQueued" | "saveExtraction" | "saveAnalysis" | "failStage">;

function describeFailure(stage: ProcessingStage, error: unknown) {
  const name = stage === "extracting" ? "Extraction" : "Risk assessment";
  if (error instanceof AgentTimeoutError) return { category: "timeout", reason: `${name} timed out.` };
  if (error instanceof SyntaxError || (error instanceof Error && error.name === "ZodError")) {
    return { category: "invalid_output", reason: `${name} returned invalid output.` };
  }
  if (error instanceof TransientAgentError) {
    return { category: "provider_unavailable", reason: `${name} failed because the provider was unavailable.` };
  }
  if (error instanceof ExtractionAgentError || error instanceof RiskAgentError || error instanceof GroqResponseError) {
    const reasons = {
      invalid_input: "received invalid input",
      invalid_output: "returned invalid output",
      refused: "was declined by the provider",
      truncated: "was truncated",
      configuration: "failed because of the provider configuration",
      provider_error: "was rejected by the provider",
    };
    return { category: error.code, reason: `${name} ${reasons[error.code]}.` };
  }
  return { category: "stage_error", reason: `${name} could not be completed.` };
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
      const { category, reason } = describeFailure(stage, error);
      console.error("Email processing failed.", { id, stage, category });
      this.repository.failStage(id, stage, reason);
    }
  }
}

function logRepositoryError(error: unknown) {
  console.error("Pipeline repository operation failed.", {
    category: "repository_error",
    errorType: error instanceof Error ? error.name : "unknown",
  });
}
