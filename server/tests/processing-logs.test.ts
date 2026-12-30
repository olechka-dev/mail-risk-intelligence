import { afterEach, expect, it, vi } from "vitest";
import { bootstrap } from "../src/bootstrap.js";
import { IngestionService } from "../src/ingestion/ingestion-service.js";
import { captureLogs } from "./capture-logs.js";

const groq = { key: "private-credential", model: "test-model" };

async function processEmail(fetchMock: typeof fetch) {
  vi.stubGlobal("fetch", fetchMock);
  const { log, entries } = captureLogs({ groq });
  const { repository, pipeline } = bootstrap({ port: 0, groq }, log);
  const { id } = await new IngestionService(repository, log).ingest({ kind: "paste", text: "private-invoice" });
  await pipeline!.processNext();
  const processing = (await repository.getById(id))!.processing;
  expect(JSON.stringify(entries)).not.toContain("private-");
  return { entries, processing, id };
}

afterEach(() => { vi.unstubAllGlobals(); });

it("keeps original Groq diagnostics in server logs without failed generations or raw responses", async () => {
  const message = "Failed to generate JSON. See 'failed_generation' for more details.";
  const { entries, processing, id } = await processEmail(async () => Response.json({
    error: { type: "invalid_request_error", code: "json_validate_failed", message, failed_generation: "private-output" },
    debug: "private-body",
  }, { status: 400, headers: { "x-request-id": "req_42" } }));
  expect(entries).toMatchObject([{
    level: 50, event: "stage.failed", emailId: id, stage: "extracting", operation: "agent", category: "invalid_output",
    error: {
      message: "Groq could not produce a schema-valid completion.",
      provider: { name: "groq", status: 400, requestId: "req_42", type: "invalid_request_error", code: "json_validate_failed", message },
    },
  }]);
  expect(processing).toEqual({ status: "failed", stage: "extracting", reason: "Extraction returned invalid output." });
});

it("redacts echoed input and credentials on retry and preserves the final transport cause", async () => {
  const failure = new TypeError("fetch failed", {
    cause: Object.assign(new Error("Connection reset by peer"), { code: "ECONNRESET", body: "private-body" }),
  });
  const { entries } = await processEmail(vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({
      error: { message: "Rate limit reached for private-invoice private-credential Bearer private-token private-user@example.org" },
    }, { status: 429, headers: { "retry-after": "0" } }))
    .mockRejectedValueOnce(failure));
  expect(entries).toMatchObject([
    { event: "stage.retry", attempt: 1, error: { provider: { status: 429, message: expect.stringContaining("Rate limit reached") } } },
    { event: "stage.failed", attempt: 2, error: {
      provider: { name: "groq" },
      cause: { message: "fetch failed", cause: { code: "ECONNRESET", message: "Connection reset by peer" } },
    } },
  ]);
});

it("omits JSON parser excerpts from malformed model output", async () => {
  const { entries } = await processEmail(async () => Response.json({
    choices: [{ finish_reason: "stop", message: { content: "private-malformed-response" } }],
  }));
  expect(entries[0]).toMatchObject({ category: "invalid_output", error: { cause: { type: "SyntaxError" } } });
});

it("links an invalid assessment to the provider request and identifies the invalid field", async () => {
  const completion = (output: unknown, requestId: string) => Response.json({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }],
  }, { headers: { "x-request-id": requestId } });
  const extraction = { sender: null, recipients: null, sentAt: null, subject: null, summary: "private-summary", facts: [] };
  const assessment = { level: "private-invalid-level", rationale: "private-reason", tags: [], entities: [], relationships: [] };
  const { entries } = await processEmail(vi.fn<typeof fetch>()
    .mockResolvedValueOnce(completion(extraction, "req_1"))
    .mockResolvedValueOnce(completion(assessment, "req_2")));
  expect(entries).toMatchObject([
    { event: "stage.completed", stage: "extracting" },
    { event: "stage.failed", stage: "assessing", category: "invalid_output", error: {
      provider: { name: "groq", status: 200, requestId: "req_2" },
      cause: { type: "ValidationError", issues: [{ path: "level" }] },
    } },
  ]);
});
