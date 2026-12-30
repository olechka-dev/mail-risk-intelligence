import express, { Router, type ErrorRequestHandler, type Request } from "express";
import {
  emailAcceptedSchema, emailListQuerySchema, emailPageSchema, emailRecordSchema,
  pasteEmailSchema, type ApiError,
} from "@mail-risk-intelligence/shared";
import { IngestionInputError, type IngestionInput, type IngestionService } from "../ingestion/ingestion-service.js";
import type { EmailRepository } from "../storage/email-repository.js";

const bodyLimit = "1mb";

class RequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

async function readSubmission(request: Request): Promise<IngestionInput> {
  if (request.is("application/json")) {
    const paste = pasteEmailSchema.safeParse(request.body);
    if (!paste.success) throw new RequestError(400, "invalid_input", "Provide a JSON object with nonblank text.");
    return { kind: "paste", text: paste.data.text };
  }
  if (!request.is("multipart/form-data")) {
    throw new RequestError(415, "unsupported_format", "Use application/json or multipart/form-data.");
  }

  let form: FormData;
  try {
    const body = new Response(request.body, { headers: { "Content-Type": request.headers["content-type"]! } });
    form = await body.formData();
  } catch {
    throw new RequestError(400, "invalid_input", "Malformed multipart upload.");
  }
  const file = form.get("file");
  if (!(file instanceof File) || Array.from(form.keys()).length !== 1) {
    throw new RequestError(400, "invalid_input", "Upload exactly one file in the file field.");
  }
  return { kind: "upload", filename: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
}

function classifyError(error: unknown): RequestError {
  if (error instanceof RequestError) return error;
  if (error instanceof IngestionInputError) {
    const status = { invalid_input: 400, unsupported_format: 415, too_large: 413 };
    return new RequestError(status[error.code], error.code, error.message);
  }
  // Express body parsers and route decoding attach an HTTP status to client errors.
  if (error instanceof Error && "status" in error) {
    switch (error.status) {
      case 400: return new RequestError(400, "invalid_input", "Malformed request.");
      case 413: return new RequestError(413, "too_large", "Request exceeds the 1 MiB limit.");
      case 415: return new RequestError(415, "unsupported_format", "Unsupported request encoding.");
    }
  }
  console.error("Email API request failed.", error);
  return new RequestError(500, "internal_error", "The email request could not be completed.");
}

export function createEmailController(
  repository: Pick<EmailRepository, "listEmails" | "getById">,
  ingestion: Pick<IngestionService, "ingest">,
) {
  const router = Router();
  router.get("/", async (request, response) => {
    const query = emailListQuerySchema.safeParse(request.query);
    if (!query.success) {
      throw new RequestError(400, "invalid_pagination", "Use a single nonnegative integer for fromIndex and count.");
    }
    const page = await repository.listEmails(query.data.fromIndex, query.data.count);
    response.json(emailPageSchema.parse(page));
  });

  router.get("/:id", async (request, response) => {
    const record = await repository.getById(request.params.id);
    if (!record) throw new RequestError(404, "not_found", "Email not found.");
    response.json(emailRecordSchema.parse(record));
  });

  router.post("/", express.json({ limit: bodyLimit }), express.raw({ type: "multipart/form-data", limit: bodyLimit }),
    async (request, response) => {
      const input = await readSubmission(request);
      const { id, processing } = await ingestion.ingest(input);
      response.location(`${request.baseUrl}/${encodeURIComponent(id)}`).status(202)
        .json(emailAcceptedSchema.parse({ id, processing }));
    },
  );

  const handleError: ErrorRequestHandler = (error, _request, response, next) => {
    if (response.headersSent) return next(error);
    const { status, code, message } = classifyError(error);
    response.status(status).json({ error: { code, message } } satisfies ApiError);
  };
  router.use(handleError);
  return router;
}
