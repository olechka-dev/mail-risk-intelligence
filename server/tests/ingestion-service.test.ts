import { readFileSync } from "node:fs";
import { seedMailboxSchema } from "@mail-risk-intelligence/shared";
import { describe, expect, it, vi } from "vitest";
import type { IngestionWriter } from "../src/contracts/email-repository.js";
import { IngestionService, maxDecodedCharacters } from "../src/ingestion/ingestion-service.js";
import { captureLogs } from "./capture-logs.js";

function setup() {
  const insertOrReturnExisting = vi.fn<IngestionWriter["insertOrReturnExisting"]>()
    .mockImplementation(record => ({ outcome: "created", id: record.id, processing: record.processing }));
  return { service: new IngestionService({ insertOrReturnExisting }, captureLogs().log), insertOrReturnExisting };
}

const fixturePath = new URL("../data/mock_mailbox_data.json", import.meta.url);
const { emails } = seedMailboxSchema.parse(JSON.parse(readFileSync(fixturePath, "utf8")));

describe("IngestionService", () => {
  it("maps each seed row to a queued record and preserves supplied attachment text", async () => {
    const { service, insertOrReturnExisting } = setup();
    for (const row of emails) {
      const result = await service.ingest({ kind: "seed", row });
      expect(insertOrReturnExisting).toHaveBeenLastCalledWith({
        id: result.id, source: "seed", seedId: row.id, receivedAt: expect.any(String),
        originalText: row.body, processing: { status: "queued" },
        headers: { sender: row.from, recipients: row.to, sentAt: row.date, subject: row.subject },
        attachments: row.attachments.map(file => ({ filename: file.filename, status: "extracted", extractedText: file.extracted_text })),
      });
    }
    expect(insertOrReturnExisting).toHaveBeenCalledTimes(emails.length);
  });

  it("accepts seed rows with readable attachment text and an empty subject and body", async () => {
    const { service } = setup();
    const row = { ...emails[0], body: "", subject: "", attachments: [{ filename: "note.txt", extracted_text: "See invoice." }] };
    await expect(service.ingest({ kind: "seed", row })).resolves.toMatchObject({ outcome: "created" });
  });

  it("preserves a duplicate seed's stored ID and state as returned by the writer", async () => {
    const { service, insertOrReturnExisting } = setup();
    const existing = { outcome: "existing", id: "already-imported", processing: { status: "complete" } } as const;
    insertOrReturnExisting.mockReturnValueOnce(existing);
    expect(await service.ingest({ kind: "seed", row: emails[0] })).toEqual(existing);
    expect(insertOrReturnExisting).toHaveBeenCalledTimes(1);
  });

  it("uses the same normalization for pasted and uploaded text, preserving the original", async () => {
    const { service, insertOrReturnExisting } = setup();
    const text = [
      "From: Jill <jill@example.org>", 'To: "Smith, Jo" <jo@example.org>,',
      "  lee@example.org", "Date: Tue, 02 Jun 2026 10:00:00 +0200", "Subject: Résumé",
      "", "Subject: this line belongs to the body", "",
    ].join("\r\n");
    await service.ingest({ kind: "paste", text });
    await service.ingest({ kind: "upload", filename: "message.TXT", bytes: Buffer.from(text) });
    const records = insertOrReturnExisting.mock.calls.map(([record]) => record);
    expect(records.map(r => r.source)).toEqual(["paste", "txt"]);
    expect(records[0].id).not.toEqual(records[1].id);
    for (const record of records) {
      expect(record.originalText).toBe(text);
      expect(record.headers).toEqual({
        sender: "Jill <jill@example.org>", recipients: ['"Smith, Jo" <jo@example.org>', "lee@example.org"],
        sentAt: "2026-06-02T08:00:00.000Z", subject: "Résumé",
      });
    }
  });

  it.each([
    { marker: "body: ", newline: "\n" },
    { marker: "Body:\r\n", newline: "\r\n" },
  ])("extracts an explicit body for both paste and TXT ($marker)", async ({ marker, newline }) => {
    const { service, insertOrReturnExisting } = setup();
    const body = ["Subject: quoted subject", "", "Second paragraph."].join(newline);
    const text = ["Date: 2026-07-15", "Subject: Outer subject", marker + body].join(newline);
    await service.ingest({ kind: "paste", text });
    await service.ingest({ kind: "upload", filename: "message.txt", bytes: Buffer.from(text) });
    for (const [record] of insertOrReturnExisting.mock.calls) {
      expect(record.originalText).toBe(text);
      expect(record.originalText.slice(record.bodyStart)).toBe(body);
      expect(record.headers).toEqual({ sentAt: "2026-07-15", subject: "Outer subject" });
    }
  });

  it.each([
    "Please review.\nBody: forwarded text",
    "  Indented first paragraph.\nBody: forwarded text",
    "Subject: Outer\n\nFrom: quoted@example.org\nBody: forwarded text",
    "From: sender@example.org\r\n  \r\nBody: forwarded text",
  ])("leaves Body: outside the initial header block alone in %j", async text => {
    const { service, insertOrReturnExisting } = setup();
    await service.ingest({ kind: "paste", text });
    const [record] = insertOrReturnExisting.mock.calls[0];
    expect(record.originalText).toBe(text);
    expect(record.bodyStart).toBeUndefined();
  });

  it("preserves forwarded content in MIME bodies without importing quoted headers", async () => {
    const { service, insertOrReturnExisting } = setup();
    const body = "To: quoted@example.org\nPlease review.\n\nBody: forwarded note";
    const text = "Subject: Outer\r\n\r\n" + body.replaceAll("\n", "\r\n");
    await service.ingest({ kind: "upload", filename: "note.eml", bytes: Buffer.from(text) });
    const [record] = insertOrReturnExisting.mock.calls[0];
    expect(record.headers).toEqual({ subject: "Outer" });
    expect(record.originalText).toBe(body);
    expect(record.bodyStart).toBeUndefined();
  });

  it("accepts plain messages with no recognizable headers", async () => {
    const { service, insertOrReturnExisting } = setup();
    const text = "Please see the following.\nFrom: quoted text";
    await service.ingest({ kind: "paste", text });
    const [record] = insertOrReturnExisting.mock.calls[0];
    expect(record.headers).toBeUndefined();
    expect(record.originalText).toBe(text);
  });

  it("keeps header-like lines after an EML Body: field inside the message", async () => {
    const { service, insertOrReturnExisting } = setup();
    const text = "Subject: Review\r\nBody: Forwarded note\r\nFrom: quoted@example.org";
    await service.ingest({ kind: "upload", filename: "note.eml", bytes: Buffer.from(text) });
    const [record] = insertOrReturnExisting.mock.calls[0];
    expect(record.headers).toEqual({ subject: "Review" });
    expect(record.originalText.slice(record.bodyStart)).toBe("Forwarded note\nFrom: quoted@example.org");
  });

  it("marks missing seed attachment text as unavailable", async () => {
    const { service, insertOrReturnExisting } = setup();
    await service.ingest({ kind: "seed", row: { ...emails[0], attachments: [{ filename: "note.txt" }] } });
    expect(insertOrReturnExisting.mock.calls[0][0].attachments).toEqual([{ filename: "note.txt", status: "unavailable" }]);
  });

  it("applies one decoded text budget to the body, headers and attachments before insertion", async () => {
    const { service, insertOrReturnExisting } = setup();
    const text = "x".repeat(maxDecodedCharacters);
    await service.ingest({ kind: "paste", text });
    const row = { ...emails[0], body: text.slice(0, -500), attachments: [{ filename: "note.txt", extracted_text: "x".repeat(500) }] };
    await expect(service.ingest({ kind: "seed", row })).rejects.toMatchObject({ code: "too_large" });
    await expect(service.ingest({ kind: "paste", text: "Subject: A\nBody: " + text })).rejects.toMatchObject({ code: "too_large" });
    expect(insertOrReturnExisting).toHaveBeenCalledTimes(1);
  });

  it("rejects unsupported uploads and invalid content before writing", async () => {
    const { service, insertOrReturnExisting } = setup();
    for (const filename of ["email.msg", "invoice.docx"]) {
      await expect(service.ingest({ kind: "upload", filename, bytes: Buffer.from("content") }))
        .rejects.toMatchObject({ code: "unsupported_format" });
    }
    for (const bytes of [Buffer.from([0xff]), Buffer.from([0]), Buffer.from("   ")]) {
      await expect(service.ingest({ kind: "upload", filename: "message.txt", bytes }))
        .rejects.toMatchObject({ code: "invalid_input" });
    }
    await expect(service.ingest({ kind: "paste", text: " \n" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(service.ingest({ kind: "paste", text: "Subject: No content\nBody: " })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(service.ingest({ kind: "seed", row: {} })).rejects.toMatchObject({ code: "invalid_input" });
    expect(insertOrReturnExisting).not.toHaveBeenCalled();
  });

  it("propagates a storage failure to the caller", async () => {
    const { service, insertOrReturnExisting } = setup();
    const failure = new Error("Storage unavailable");
    insertOrReturnExisting.mockImplementationOnce(() => {
      throw failure;
    });
    await expect(service.ingest({ kind: "paste", text: "Hello" })).rejects.toBe(failure);
  });
});
