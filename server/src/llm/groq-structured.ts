import { TransientAgentError } from "../contracts/pipeline-agents.js";

type GroqErrorCode = "configuration" | "provider_error" | "refused" | "truncated" | "invalid_output";

export class GroqResponseError extends Error {
  constructor(readonly code: GroqErrorCode, message: string) {
    super(message);
    this.name = "GroqResponseError";
  }
}

export function strictResponseFormat(name: string, schema: Record<string, unknown>) {
  return { type: "json_schema", json_schema: { name, strict: true, schema } } as const;
}

interface StructuredRequest {
  systemPrompt: string;
  input: unknown;
  responseFormat: ReturnType<typeof strictResponseFormat>;
  signal: AbortSignal;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new GroqResponseError("invalid_output", "Groq returned malformed JSON.");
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
    throw new GroqResponseError("refused", "Groq declined the completion request.");
  }
  if (choice?.finish_reason === "length") {
    throw new GroqResponseError("truncated", "Groq truncated the response.");
  }
  const content = choice?.message?.content;
  if (choice?.finish_reason !== "stop" || typeof content !== "string" || !content.trim()) {
    throw new GroqResponseError("invalid_output", "Groq returned no completed response.");
  }
  return content;
}

export async function requestStructuredJson({ systemPrompt, input, responseFormat, signal }: StructuredRequest): Promise<unknown> {
  signal.throwIfAborted();
  const key = process.env.GROQ_API_KEY?.trim();
  const model = process.env.GROQ_MODEL?.trim();
  if (!key || !model) throw new GroqResponseError("configuration", "Set GROQ_API_KEY and GROQ_MODEL for structured completions.");

  const payload = JSON.stringify({
    model, temperature: 0, response_format: responseFormat,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: JSON.stringify(input) },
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
  } catch (e) {
    console.log('Error from api', e, (e as any)?.message);
    signal.throwIfAborted();
    throw new TransientAgentError();
  }
  signal.throwIfAborted();
  if (response.status === 429 || response.status >= 500) {
        console.log('Error from api', response);

    throw new TransientAgentError(retryAfterMs(response.headers.get("retry-after")));
  }
  if (!response.ok) {
    if ([401, 403, 404].includes(response.status)) {
      throw new GroqResponseError("configuration", "Check the Groq credential and configured model.");
    }
    if ([400, 422].includes(response.status) && /json_validate_failed|failed_generation/i.test(body)) {
      throw new GroqResponseError("invalid_output", "Groq could not produce a schema-valid completion.");
    }
    if ([400, 422].includes(response.status) && /response[_ ]format|json[_ ]schema|structured output|model_not_found/i.test(body)) {
      throw new GroqResponseError("configuration", "Check that the configured Groq model accepts the strict response schema.");
    }
    throw new GroqResponseError("provider_error", `Groq rejected the completion request (HTTP ${response.status}).`);
  }
  return parseJson(completionContent(parseJson(body)));
}
