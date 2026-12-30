import { extractionSchema, type Extraction } from "@mail-risk-intelligence/shared";
import type { GroqConfig } from "../../config.js";
import { AgentError, type ExtractionInput, type PipelineAgents } from "../../contracts/pipeline-agents.js";
import { requestStructuredJson } from "../../llm/groq-structured.js";
import { extractionPrompt, extractionResponseFormat } from "./extraction-prompt.js";

function validateExtraction(output: unknown, headers: ExtractionInput["headers"]): Extraction {
  const parsed = extractionSchema.safeParse(output);
  if (!parsed.success) throw new AgentError("invalid_output", "Extraction does not match the required schema.");
  const result = parsed.data;
  return {
    ...result,
    sender: headers?.sender ?? result.sender,
    recipients: headers?.recipients ?? result.recipients,
    sentAt: headers?.sentAt ?? result.sentAt,
    subject: headers?.subject ?? result.subject,
  };
}

export function createExtractionAgent(config: GroqConfig): PipelineAgents["extract"] {
  return async ({ headers, originalText, attachments }, signal) => {
    const output = await requestStructuredJson(config, {
      systemPrompt: extractionPrompt,
      input: { headers, originalText, attachments },
      responseFormat: extractionResponseFormat,
      signal,
    });
    return validateExtraction(output, headers);
  };
}
