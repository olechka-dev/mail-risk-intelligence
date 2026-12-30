import type { EmailRecord, Extraction, ProcessingState, RiskAnalysis } from "@mail-risk-intelligence/shared";

export type ProcessingStage = Extract<ProcessingState, { status: "failed" }>["stage"];
export type ExtractionInput = Pick<EmailRecord, "originalText" | "headers" | "attachments">;

export interface PipelineAgents {
  extract(input: ExtractionInput, signal: AbortSignal): Promise<Extraction>;
  assess(extraction: Extraction, signal: AbortSignal): Promise<RiskAnalysis>;
}

export type AgentErrorCode = "invalid_input" | "invalid_output" | "refused" | "truncated"
  | "configuration" | "provider_error" | "provider_unavailable" | "timeout";

export class AgentError extends Error {
  constructor(readonly code: AgentErrorCode, message: string, readonly retryAfterMs?: number) {
    super(message);
    this.name = "AgentError";
  }

  static unavailable(retryAfterMs?: number) {
    return new AgentError("provider_unavailable", "The model provider is temporarily unavailable.", retryAfterMs);
  }
}
