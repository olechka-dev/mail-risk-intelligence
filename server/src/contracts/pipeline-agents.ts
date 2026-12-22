import type { EmailRecord, Extraction, ProcessingState } from "@mail-risk-intelligence/shared";

export type ProcessingStage = Extract<ProcessingState, { status: "failed" }>["stage"];
export type ExtractionInput = Pick<EmailRecord, "originalText" | "headers" | "attachments">;

export interface PipelineAgents {
  extract(input: ExtractionInput, signal: AbortSignal): Promise<unknown>;
  assess(extraction: Extraction, signal: AbortSignal): Promise<unknown>;
}

/** Agent adapters use this for transient network errors, rate limits, and provider 5xx responses. */
export class TransientAgentError extends Error {
  constructor(readonly retryAfterMs = 1000) {
    super("The model provider is temporarily unavailable.");
  }
}
