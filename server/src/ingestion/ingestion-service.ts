import { randomUUID } from "node:crypto";
import { AttachmentIssue, emailRecordSchema, rawEmailSchema, type EmailRecord } from "@mail-risk-intelligence/shared";
import type { IngestionResult, IngestionWriter } from "../contracts/email-repository.js";
import { decodeUpload } from "./decode-upload.js";
import { ApplicationError } from "../application-error.js";
import { elapsedMs, type Logger } from "../logger.js";
import { findBodyField, readTextHeaders } from "./text-headers.js";

export type IngestionInput =
  | { kind: "seed"; row: unknown }
  | { kind: "paste"; text: string }
  | { kind: "upload"; filename: string; bytes: Uint8Array };

export const maxDecodedCharacters = 100_000;

function decodedLength({ originalText, bodyStart = 0, headers, attachments }: EmailRecord) {
  const headerLength = [headers?.sender, headers?.subject, headers?.sentAt, ...(headers?.recipients ?? [])]
    .reduce((sum, value) => sum + (value?.length ?? 0), 0);
  const attachmentLength = attachments.reduce((sum, file) =>
    sum + file.filename.length + (file.extractedText?.length ?? 0), 0);
  return originalText.length - bodyStart + headerLength + attachmentLength;
}

async function normalize(input: IngestionInput, onAttachmentError: (index: number, error: Error) => void) {
  if (input.kind === "seed") {
    const parsed = rawEmailSchema.safeParse(input.row);
    if (!parsed.success) throw new ApplicationError("invalid_input", "Invalid seed email.", { cause: parsed.error });
    const row = parsed.data;
    return {
      source: "seed", seedId: row.id, originalText: row.body,
      headers: {
        sender: row.from, recipients: row.to, sentAt: row.date,
        subject: row.subject.trim() || undefined,
      },
      attachments: row.attachments.map(({ filename, extracted_text }) => extracted_text?.trim()
        ? { filename, status: "extracted", extractedText: extracted_text }
        : { filename, status: AttachmentIssue.Unavailable }),
    };
  }

  const { source, text, headerText, bodyStart, attachments } = input.kind === "paste"
    ? { source: "paste", text: input.text, headerText: undefined, bodyStart: undefined, attachments: [] }
    : await decodeUpload(input.filename, input.bytes, onAttachmentError);
  if (text.includes("\0")) {
    throw new ApplicationError("invalid_input", "The message contains binary data.");
  }
  if (headerText !== undefined) {
    return { source, originalText: text, bodyStart, headers: readTextHeaders(headerText), attachments };
  }
  const marker = findBodyField(text);
  const headers = readTextHeaders(text.slice(0, marker?.index));
  return { source, originalText: text, bodyStart: marker?.bodyStart, headers, attachments };
}

export class IngestionService {
  constructor(private readonly writer: IngestionWriter, private readonly log: Logger) {}

  async ingest(input: IngestionInput): Promise<IngestionResult> {
    const start = performance.now();
    const id = randomUUID();
    const normalized = await normalize(input, (attachmentIndex, error) => {
      this.log.warn({
        event: "attachment.failed", stage: "attachment.decode", category: "unreadable",
        emailId: id, attachmentIndex, durationMs: elapsedMs(start), error,
      }, "Could not read an attachment. Continuing with the rest of the email.");
    });
    const record = emailRecordSchema.safeParse({
      ...normalized, id,
      receivedAt: new Date().toISOString(),
      processing: { status: "queued" },
    });
    if (!record.success) throw new ApplicationError("invalid_input", "Provide valid message text or a readable attachment.", { cause: record.error });
    if (decodedLength(record.data) > maxDecodedCharacters) {
      const limit = maxDecodedCharacters.toLocaleString("en-US");
      throw new ApplicationError("too_large", `Decoded email and attachments exceed the limit of ${limit} characters.`);
    }
    return this.writer.insertOrReturnExisting(record.data);
  }
}
