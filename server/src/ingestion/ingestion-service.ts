import { randomUUID } from "node:crypto";
import { emailRecordSchema, rawEmailSchema } from "@mail-risk-intelligence/shared";
import type { IngestionResult, IngestionWriter } from "../contracts/ingestion-writer.js";
import { decodeUpload } from "./decode-upload.js";
import { IngestionInputError } from "./ingestion-input-error.js";
import { readTextHeaders } from "./text-headers.js";
export { IngestionInputError } from "./ingestion-input-error.js";

export type IngestionInput =
  | { kind: "seed"; row: unknown }
  | { kind: "paste"; text: string }
  | { kind: "upload"; filename: string; bytes: Uint8Array };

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
      attachments: row.attachments.map(file => ({
        filename: file.filename, extractedText: file.extracted_text,
      })),
    };
  }

  const { source, text, headerText, attachments } = input.kind === "paste"
    ? { source: "paste", text: input.text, headerText: undefined, attachments: [] }
    : await decodeUpload(input.filename, input.bytes);
  if (text.includes("\0")) {
    throw new IngestionInputError("invalid_input", "The message contains binary data.");
  }
  const bodyField = /^body:[ \t]*(?:\r?\n)?/im.exec(text);
  const originalText = bodyField ? text.slice(bodyField.index + bodyField[0].length) : text;
  const textHeaders = readTextHeaders(bodyField ? text.slice(0, bodyField.index) : text);
  const envelope = headerText ? readTextHeaders(headerText) : undefined;
  const headers = envelope ? { ...textHeaders, ...envelope } : textHeaders;
  return { source, originalText, headers, attachments };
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
    return this.writer.insertOrReturnExisting(record.data);
  }
}
