import { extractionSchema, type Extraction } from "@mail-risk-intelligence/shared";
import type { ExtractionInput } from "../../contracts/pipeline-agents.js";
import { GroqResponseError, requestStructuredJson } from "../../llm/groq-structured.js";
import { extractionPrompt, extractionResponseFormat } from "./extraction-prompt.js";

export class ExtractionAgentError extends Error {
  constructor(readonly code: GroqResponseError["code"], message: string) {
    super(message);
    this.name = "ExtractionAgentError";
  }
}

function validateExtraction(output: unknown, headers: ExtractionInput["headers"]): Extraction {
  const parsed = extractionSchema.safeParse(output);
  if (!parsed.success) throw new ExtractionAgentError("invalid_output", "Extraction does not match the required schema.");
  const result = parsed.data;
  return {
    ...result,
    sender: headers?.sender ?? result.sender,
    recipients: headers?.recipients ?? result.recipients,
    sentAt: headers?.sentAt ?? result.sentAt,
    subject: headers?.subject ?? result.subject,
  };
}

export async function extract(input: ExtractionInput, signal: AbortSignal): Promise<Extraction> {
  const { headers, originalText, attachments } = input;
  try {
    const output = await requestStructuredJson({
      systemPrompt: extractionPrompt,
      input: { headers, originalText, attachments },
      responseFormat: extractionResponseFormat,
      signal,
    });
    return validateExtraction(output, headers);
  } catch (error) {
    // Preserve the extraction adapter's public error type for its callers.
    if (error instanceof GroqResponseError) throw new ExtractionAgentError(error.code, error.message);
    throw error;
  }
}
