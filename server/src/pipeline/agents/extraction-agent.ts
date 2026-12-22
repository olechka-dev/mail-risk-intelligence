import { extractionSchema, type Extraction } from "@mail-risk-intelligence/shared";
import type { ExtractionInput } from "../../contracts/pipeline-agents.js";
import { GroqResponseError, requestStructuredJson } from "../../llm/groq-structured.js";
import { extractionPrompt, extractionResponseFormat } from "./extraction-prompt.js";

type ExtractionErrorCode = GroqResponseError["code"] | "invalid_evidence";

export class ExtractionAgentError extends Error {
  constructor(readonly code: ExtractionErrorCode, message: string) {
    super(message);
    this.name = "ExtractionAgentError";
  }
}

function validateExtraction(output: unknown, input: ExtractionInput): Extraction {
  const parsed = extractionSchema.safeParse(output);
  if (!parsed.success) throw new ExtractionAgentError("invalid_output", "Extraction does not match the required schema.");
  const result = parsed.data;
  for (const { value, source } of result.facts) {
    console.log('fact checking', source.text, input.originalText);
    const hasQuote = source.kind === "body" ? input.originalText.includes(source.text) :
      input.attachments.some(file => file.filename === source.filename && file.extractedText?.includes(source.text));
    if (!hasQuote || !source.text.includes(value)) {
      throw new ExtractionAgentError("invalid_evidence", "An extracted fact is unsupported by its cited source.");
    }
  }
  const headers = input.headers;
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
    return validateExtraction(output, input);
  } catch (error) {
    // Preserve the extraction adapter's public error type for its callers.
    if (error instanceof GroqResponseError) throw new ExtractionAgentError(error.code, error.message);
    throw error;
  }
}
