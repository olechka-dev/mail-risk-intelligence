import type { EmailRecord, Extraction, RiskAnalysis } from "@mail-risk-intelligence/shared";

export type ExtractionInput = Pick<EmailRecord, "originalText" | "headers" | "attachments">;

export interface PipelineAgents {
  extract(input: ExtractionInput, signal: AbortSignal): Promise<Extraction>;
  assess(extraction: Extraction, signal: AbortSignal): Promise<RiskAnalysis>;
}

export type AgentErrorCode = "invalid_input" | "invalid_output" | "refused" | "truncated"
  | "configuration" | "provider_error" | "provider_unavailable" | "timeout";

export interface ProviderDiagnostic {
  name: string;
  status?: number;
  requestId?: string;
  code?: string;
  type?: string;
  message?: string;
}

interface AgentErrorOptions extends ErrorOptions {
  retryAfterMs?: number;
  provider?: ProviderDiagnostic;
}

export class AgentError extends Error {
  readonly retryAfterMs?: number;
  readonly provider?: ProviderDiagnostic;

  constructor(readonly code: AgentErrorCode, message: string, options: AgentErrorOptions = {}) {
    super(message, options);
    this.name = "AgentError";
    this.retryAfterMs = options.retryAfterMs;
    this.provider = options.provider;
  }

  static unavailable(retryAfterMs?: number, options?: AgentErrorOptions) {
    return new AgentError("provider_unavailable", "The model provider is temporarily unavailable.", { ...options, retryAfterMs });
  }
}
