import type { ZodType } from "zod";
import type { GroqConfig } from "../config.js";
import { AgentError, type ProviderDiagnostic } from "../contracts/pipeline-agents.js";

export function strictResponseFormat(name: string, validator: ZodType) {
  const { $schema, ...schema } = validator.toJSONSchema({
    target: "draft-04",
    override({ jsonSchema: field }) {
      // Keep the existing Groq wire format. Zod enforces text and date constraints locally.
      delete field.minLength;
      delete field.pattern;
      delete field.format;
      if (field.oneOf) {
        field.anyOf = field.oneOf;
        delete field.oneOf;
      }
      if (field.anyOf?.length === 2 && field.anyOf[0].type === "array" && field.anyOf[1].type === "null") {
        field.type = ["array", "null"];
        field.items = field.anyOf[0].items;
        delete field.anyOf;
      }
    },
  });
  return { type: "json_schema", json_schema: { name, strict: true, schema } } as const;
}

interface StructuredRequest {
  systemPrompt: string;
  input: unknown;
  responseFormat: ReturnType<typeof strictResponseFormat>;
  signal: AbortSignal;
}

function parseJson(text: string, provider: ProviderDiagnostic): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new AgentError("invalid_output", "Groq returned malformed JSON.", { provider, cause });
  }
}

function retryAfterMs(header: string | null): number | undefined {
  if (!header?.trim()) return undefined;
  if (/^\d+(\.\d+)?$/.test(header)) return Number(header) * 1000;
  const date = Date.parse(header);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

function completionContent(body: unknown, provider: ProviderDiagnostic): string {
  const response = body as { choices?: { finish_reason?: unknown; message?: { refusal?: unknown; content?: unknown } }[] } | null;
  const choice = Array.isArray(response?.choices) ? response.choices[0] : undefined;
  if (choice?.message?.refusal || choice?.finish_reason === "content_filter") {
    throw new AgentError("refused", "Groq declined the completion request.", { provider });
  }
  if (choice?.finish_reason === "length") {
    throw new AgentError("truncated", "Groq truncated the response.", { provider });
  }
  const content = choice?.message?.content;
  if (choice?.finish_reason !== "stop" || typeof content !== "string" || !content.trim()) {
    throw new AgentError("invalid_output", "Groq returned no completed response.", { provider });
  }
  return content;
}

// A provider message can echo a prompt, an attachment or a failed generation.
function providerMessage(message: string, input: unknown): string {
  if (message.length > 4096 || /\b(?:failed_generation|originalText|extractedText|messages|content)["']?\s*[:=]|\b(?:Subject|From|Body):/i.test(message)) {
    return "[message omitted: possible document content]";
  }
  let result = message;
  function redact(value: unknown) {
    if (typeof value === "string" && value.length >= 3) {
      for (const line of value.split(/\r?\n/)) {
        const text = line.trim();
        if (text.length >= 3 && result.includes(text)) result = result.replaceAll(text, "[redacted]");
      }
    } else if (value && typeof value === "object") {
      Object.values(value).forEach(redact);
    }
  }
  redact(input);
  return result;
}

function httpFailure(response: Response, body: string, input: unknown, provider: ProviderDiagnostic): AgentError {
  // Only retain the provider's error fields, never the HTTP body or generated content.
  let detail: Record<string, unknown> | undefined;
  try {
    const data = JSON.parse(body);
    detail = data?.error;
    const id = data?.x_groq?.id ?? data?.request_id;
    if (typeof id === "string" && /^[\w.-]{1,100}$/.test(id)) provider.requestId ??= id;
  } catch {
    // Proxies sometimes return HTML or plain text. The HTTP status and request ID still apply.
  }
  if (typeof detail?.message === "string") provider.message = providerMessage(detail.message, input);
  if (typeof detail?.type === "string" && /^[\w.-]{1,100}$/.test(detail.type)) provider.type = detail.type;
  if (typeof detail?.code === "number" || (typeof detail?.code === "string" && /^[\w.-]{1,100}$/.test(detail.code))) {
    provider.code = String(detail.code);
  }
  const { status } = response;
  if (status === 429 || status >= 500) {
    return AgentError.unavailable(retryAfterMs(response.headers.get("retry-after")), { provider });
  }
  if ([401, 403, 404].includes(status)) {
    return new AgentError("configuration", "Check the Groq credential and configured model.", { provider });
  }
  if ([400, 422].includes(status) && /json_validate_failed|failed_generation/i.test(body)) {
    return new AgentError("invalid_output", "Groq could not produce a schema-valid completion.", { provider });
  }
  if ([400, 422].includes(status) && /response[_ ]format|json[_ ]schema|structured output|model_not_found/i.test(body)) {
    return new AgentError("configuration", "Check that the configured Groq model accepts the strict response schema.", { provider });
  }
  return new AgentError("provider_error", `Groq rejected the completion request (HTTP ${status}).`, { provider });
}

export async function requestStructuredJson(
  { key, model }: GroqConfig,
  { systemPrompt, input, responseFormat, signal }: StructuredRequest,
): Promise<{ output: unknown; provider: ProviderDiagnostic }> {
  signal.throwIfAborted();

  const payload = JSON.stringify({
    model, temperature: 0, response_format: responseFormat,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: JSON.stringify(input) },
    ],
  });
  const provider: ProviderDiagnostic = { name: "groq" };
  let response: Response;
  let body: string;
  try {
    response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: payload,
    });
    provider.status = response.status;
    provider.requestId = response.headers.get("x-request-id") ?? undefined;
    body = await response.text();
  } catch (cause) {
    signal.throwIfAborted();
    throw AgentError.unavailable(undefined, { cause, provider });
  }
  signal.throwIfAborted();
  if (!response.ok) throw httpFailure(response, body, input, provider);
  const content = completionContent(parseJson(body, provider), provider);
  return { output: parseJson(content, provider), provider };
}
