import { extractionSchema, riskAnalysisSchema, type Extraction, type RiskAnalysis } from "@mail-risk-intelligence/shared";
import { requestStructuredJson } from "../../llm/groq-structured.js";
import { riskPrompt, riskResponseFormat } from "./risk-prompt.js";

export class RiskAgentError extends Error {
  constructor(readonly code: "invalid_input" | "invalid_output", message: string) {
    super(message);
    this.name = "RiskAgentError";
  }
}

export async function assess(extraction: Extraction, signal: AbortSignal): Promise<RiskAnalysis> {
  signal.throwIfAborted();
  const input = extractionSchema.safeParse(extraction);
  if (!input.success) throw new RiskAgentError("invalid_input", "Assessment requires a valid extraction.");

  const output = await requestStructuredJson({
    systemPrompt: riskPrompt, input: input.data, responseFormat: riskResponseFormat, signal,
  });
  const analysis = riskAnalysisSchema.safeParse(output);
  if (!analysis.success) throw new RiskAgentError("invalid_output", "Assessment does not match the required risk and graph schema.");

  return analysis.data;
}
