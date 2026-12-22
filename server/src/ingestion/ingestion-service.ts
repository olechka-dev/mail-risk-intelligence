import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import { emailRecordSchema, rawEmailSchema } from "@mail-risk-intelligence/shared";
import type { IngestionResult, IngestionWriter } from "../contracts/ingestion-writer.js";
import { readTextHeaders } from "./text-headers.js";

export type IngestionInput =
  | { kind: "seed"; row: unknown }
  | { kind: "paste"; text: string }
  | { kind: "upload"; filename: string; bytes: Uint8Array };

export class IngestionInputError extends Error {
  constructor(readonly code: "invalid_input" | "unsupported_format", message: string) {
    super(message);
    this.name = "IngestionInputError";
  }
}

function decodeUpload(filename: string, bytes: Uint8Array): string {
  if (extname(filename).toLowerCase() !== ".txt") {
    throw new IngestionInputError("unsupported_format", "Only .txt uploads are supported.");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new IngestionInputError("invalid_input", "The .txt file must contain UTF-8 text.");
  }
}

function normalize(input: IngestionInput) {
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

  const text = input.kind === "paste" ? input.text : decodeUpload(input.filename, input.bytes);
  if (text.includes("\0")) {
    throw new IngestionInputError("invalid_input", "The message contains binary data.");
  }
  const bodyField = /^body:[ \t]*(?:\r?\n)?/im.exec(text);
  const originalText = bodyField ? text.slice(bodyField.index + bodyField[0].length) : text;
  const headers = readTextHeaders(bodyField ? text.slice(0, bodyField.index) : text);
  
  return {
    source: input.kind === "paste" ? "paste" : "txt",
    originalText, headers, attachments: [],
  };
}

export class IngestionService {
  constructor(private readonly writer: IngestionWriter) {}

  async ingest(input: IngestionInput): Promise<IngestionResult> {
    const record = emailRecordSchema.safeParse({
      ...normalize(input),
      id: randomUUID(),
      receivedAt: new Date().toISOString(),
      processing: { status: "queued" },
    });
    if (!record.success) throw new IngestionInputError("invalid_input", record.error.message);
    return this.writer.insertOrReturnExisting(record.data);
  }
}
