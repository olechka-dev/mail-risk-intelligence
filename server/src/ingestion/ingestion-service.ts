import { randomUUID } from "node:crypto";
import { AttachmentIssue, emailRecordSchema, rawEmailSchema, type EmailRecord } from "@mail-risk-intelligence/shared";
import type { IngestionResult, IngestionWriter } from "../contracts/ingestion-writer.js";
import { decodeUpload } from "./decode-upload.js";
import { IngestionInputError } from "./ingestion-input-error.js";
import { findBodyField, readTextHeaders } from "./text-headers.js";
export { IngestionInputError } from "./ingestion-input-error.js";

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

async function normalize(input: IngestionInput) {
  if (input.kind === "seed") {
    const parsed = rawEmailSchema.safeParse(input.row);
    if (!parsed.success) throw new IngestionInputError("invalid_input", parsed.error.message);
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
    : await decodeUpload(input.filename, input.bytes);
  if (text.includes("\0")) {
    throw new IngestionInputError("invalid_input", "The message contains binary data.");
  }
  if (headerText !== undefined) {
    return { source, originalText: text, bodyStart, headers: readTextHeaders(headerText), attachments };
  }
  const marker = findBodyField(text);
  const headers = readTextHeaders(text.slice(0, marker?.index));
  return { source, originalText: text, bodyStart: marker?.bodyStart, headers, attachments };
}

export class IngestionService {
  constructor(private readonly writer: IngestionWriter) {}

  async ingest(input: IngestionInput): Promise<IngestionResult> {
    const record = emailRecordSchema.safeParse({
      ...await normalize(input),
      id: randomUUID(),
      receivedAt: new Date().toISOString(),
      processing: { status: "queued" },
    });
    if (!record.success) throw new IngestionInputError("invalid_input", record.error.message);
    if (decodedLength(record.data) > maxDecodedCharacters) {
      const limit = maxDecodedCharacters.toLocaleString("en-US");
      throw new IngestionInputError("too_large", `Decoded email and attachments exceed the limit of ${limit} characters.`);
    }
    return this.writer.insertOrReturnExisting(record.data);
  }
}
