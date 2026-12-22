import { extractionSchema, type Extraction } from "@mail-risk-intelligence/shared";
import { TransientAgentError, type ExtractionInput } from "../../contracts/pipeline-agents.js";
import { extractionPrompt, extractionResponseFormat } from "./extraction-prompt.js";

type ExtractionErrorCode = "configuration" | "provider_error" | "refused" | "truncated" | "invalid_output" | "invalid_evidence";

export class ExtractionAgentError extends Error {
  constructor(readonly code: ExtractionErrorCode, message: string) {
    super(message);
    this.name = "ExtractionAgentError";
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ExtractionAgentError("invalid_output", "Groq returned malformed JSON.");
  }
}

function retryAfterMs(header: string | null): number | undefined {
  if (!header?.trim()) return undefined;
  if (/^\d+(\.\d+)?$/.test(header)) return Number(header) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

function completionContent(body: unknown): string {
  const response = body as { choices?: { finish_reason?: unknown; message?: { refusal?: unknown; content?: unknown } }[] } | null;
  const choice = Array.isArray(response?.choices) ? response.choices[0] : undefined;
  if (choice?.message?.refusal || choice?.finish_reason === "content_filter") {
    throw new ExtractionAgentError("refused", "Groq declined the extraction request.");
  }
  if (choice?.finish_reason === "length") {
    throw new ExtractionAgentError("truncated", "Groq returned an incomplete extraction.");
  }
  const content = choice?.message?.content;
  if (choice?.finish_reason !== "stop" || typeof content !== "string" || !content.trim()) {
    throw new ExtractionAgentError("invalid_output", "Groq returned no completed extraction.");
  }
  return content;
}

function validateExtraction(content: string, input: ExtractionInput): Extraction {
  const parsed = extractionSchema.safeParse(parseJson(content));
  if (!parsed.success) throw new ExtractionAgentError("invalid_output", "Extraction does not match the required schema.");
  const result = parsed.data;
  for (const { value, source } of result.facts) {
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
  signal.throwIfAborted();
  const key = process.env.GROQ_API_KEY?.trim();
  const model = process.env.GROQ_MODEL?.trim();
  if (!key || !model) throw new ExtractionAgentError("configuration", "Set GROQ_API_KEY and GROQ_MODEL for extraction.");

  const { headers, originalText, attachments } = input;
  const payload = JSON.stringify({
    model, temperature: 0, response_format: extractionResponseFormat,
    messages: [
      { role: "system", content: extractionPrompt },
      { role: "user", content: JSON.stringify({ headers, originalText, attachments }) },
    ],
  });
  let response: Response;
  let body: string;
  try {
    response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: payload,
    });
    body = await response.text();
  } catch {
    signal.throwIfAborted();
    throw new TransientAgentError();
  }
  signal.throwIfAborted();
  if (response.status === 429 || response.status >= 500) {
    throw new TransientAgentError(retryAfterMs(response.headers.get("retry-after")));
  }
  if (!response.ok) {
    if ([401, 403, 404].includes(response.status)) {
      throw new ExtractionAgentError("configuration", "Check the Groq credential and configured model.");
    }
    if ([400, 422].includes(response.status) && /json_validate_failed|failed_generation/i.test(body)) {
      throw new ExtractionAgentError("invalid_output", "Groq could not produce a schema-valid extraction.");
    }
    if ([400, 422].includes(response.status) && /response[_ ]format|json[_ ]schema|structured output|model_not_found/i.test(body)) {
      throw new ExtractionAgentError("configuration", "Check that the configured Groq model accepts the strict extraction schema.");
    }
    throw new ExtractionAgentError("provider_error", `Groq rejected the extraction request (HTTP ${response.status}).`);
  }
  return validateExtraction(completionContent(parseJson(body)), input);
}
