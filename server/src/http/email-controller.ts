import express, { Router, type Request } from "express";
import {
  emailAcceptedSchema, emailListQuerySchema, emailPageSchema, emailRecordSchema,
  pasteEmailSchema,
} from "@mail-risk-intelligence/shared";
import { ApplicationError } from "../application-error.js";
import type { IngestionInput, IngestionService } from "../ingestion/ingestion-service.js";
import type { EmailReader } from "../contracts/email-repository.js";

const bodyLimit = "1mb";

async function readSubmission(request: Request): Promise<IngestionInput> {
  if (request.is("application/json")) {
    const paste = pasteEmailSchema.safeParse(request.body);
    if (!paste.success) throw new ApplicationError("invalid_input", "Provide a JSON object with nonblank text.");
    return { kind: "paste", text: paste.data.text };
  }
  if (!request.is("multipart/form-data")) {
    throw new ApplicationError("unsupported_format", "Use application/json or multipart/form-data.");
  }

  let form: FormData;
  try {
    const body = new Response(request.body, { headers: { "Content-Type": request.headers["content-type"]! } });
    form = await body.formData();
  } catch (cause) {
    throw new ApplicationError("invalid_input", "Malformed multipart upload.", { cause });
  }
  const file = form.get("file");
  if (!(file instanceof File) || Array.from(form.keys()).length !== 1) {
    throw new ApplicationError("invalid_input", "Upload exactly one file in the file field.");
  }
  return { kind: "upload", filename: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
}

export function createEmailController(
  repository: EmailReader,
  ingestion: Pick<IngestionService, "ingest">,
) {
  const router = Router();
  router.get("/", async (request, response) => {
    response.locals.stage = "emails.list";
    const query = emailListQuerySchema.safeParse(request.query);
    if (!query.success) {
      throw new ApplicationError("invalid_pagination", "Use a single nonnegative integer for fromIndex and count.");
    }
    const page = await repository.listEmails(query.data.fromIndex, query.data.count);
    response.json(emailPageSchema.parse(page));
  });

  router.get("/:id", async (request, response) => {
    response.locals.stage = "emails.detail";
    const record = await repository.getById(request.params.id);
    if (!record) throw new ApplicationError("not_found", "Email not found.");
    response.locals.emailId = record.id;
    response.json(emailRecordSchema.parse(record));
  });

  router.post("/", express.json({ limit: bodyLimit }), express.raw({ type: "multipart/form-data", limit: bodyLimit }),
    async (request, response) => {
      response.locals.stage = "emails.submission";
      const input = await readSubmission(request);
      response.locals.stage = "ingestion";
      const { id, processing } = await ingestion.ingest(input);
      response.locals.emailId = id;
      response.location(`${request.baseUrl}/${encodeURIComponent(id)}`).status(202)
        .json(emailAcceptedSchema.parse({ id, processing }));
    },
  );

  return router;
}
