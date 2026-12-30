import type { ZodType } from "zod";
import { AgentError } from "../contracts/pipeline-agents.js";

export function getGroqConfig() {
  const key = process.env.GROQ_API_KEY?.trim();
  const model = process.env.GROQ_MODEL?.trim();
  return key && model ? { key, model } : undefined;
}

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

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new AgentError("invalid_output", "Groq returned malformed JSON.");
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
    throw new AgentError("refused", "Groq declined the completion request.");
  }
  if (choice?.finish_reason === "length") {
    throw new AgentError("truncated", "Groq truncated the response.");
  }
  const content = choice?.message?.content;
  if (choice?.finish_reason !== "stop" || typeof content !== "string" || !content.trim()) {
    throw new AgentError("invalid_output", "Groq returned no completed response.");
  }
  return content;
}

export async function requestStructuredJson({ systemPrompt, input, responseFormat, signal }: StructuredRequest): Promise<unknown> {
  signal.throwIfAborted();
  const config = getGroqConfig();
  if (!config) throw new AgentError("configuration", "Set GROQ_API_KEY and GROQ_MODEL for structured completions.");
  const { key, model } = config;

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
  } catch {
    signal.throwIfAborted();
    throw AgentError.unavailable();
  }
  signal.throwIfAborted();
  if (response.status === 429 || response.status >= 500) {
    throw AgentError.unavailable(retryAfterMs(response.headers.get("retry-after")));
  }
  if (!response.ok) {
    if ([401, 403, 404].includes(response.status)) {
      throw new AgentError("configuration", "Check the Groq credential and configured model.");
    }
    if ([400, 422].includes(response.status) && /json_validate_failed|failed_generation/i.test(body)) {
      throw new AgentError("invalid_output", "Groq could not produce a schema-valid completion.");
    }
    if ([400, 422].includes(response.status) && /response[_ ]format|json[_ ]schema|structured output|model_not_found/i.test(body)) {
      throw new AgentError("configuration", "Check that the configured Groq model accepts the strict response schema.");
    }
    throw new AgentError("provider_error", `Groq rejected the completion request (HTTP ${response.status}).`);
  }
  return parseJson(completionContent(parseJson(body)));
}
