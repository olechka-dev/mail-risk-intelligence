import { once } from "node:events";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import express from "express";
import { apiErrorSchema, emailAcceptedSchema, emailPageSchema, emailRecordSchema } from "@mail-risk-intelligence/shared";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { IngestionService } from "../src/ingestion/ingestion-service.js";
import { SeedInitializer } from "../src/ingestion/seed-initializer.js";
import { createEmailController } from "../src/routes/email-controller.js";
import { EmailRepository } from "../src/storage/email-repository.js";

async function startApi() {
  const repository = new EmailRepository();
  const ingestion = new IngestionService(repository);
  const app = express();
  app.use("/api/emails", createEmailController(repository, ingestion));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, url: origin + "/api/emails", ingestion, repository };
}

function upload(content: BlobPart, filename: string) {
  const form = new FormData();
  form.append("file", new Blob([content]), filename);
  return form;
}

describe("email HTTP routes", () => {
  it("lists seeded emails and makes paste and TXT submissions immediately available by ID", async () => {
    const { url, origin, ingestion } = await startApi();
    const summary = await new SeedInitializer(ingestion).initialize("data/mock_mailbox_data.json");
    const response = await fetch(url);
    expect(response.status).toBe(200);
    const seeded = emailPageSchema.parse(await response.json());
    expect(seeded.total).toBe(10);
    expect(seeded.total).toBe(summary.created);
    const seed = emailRecordSchema.parse(await (await fetch(`${url}/${seeded.items[0].id}`)).json());
    expect(seed.source).toBe("seed");
    expect(seed.headers?.subject).toBe(seeded.items[0].subject);

    const text = "  Preserve whitespace.\n";
    const requests: [string, RequestInit][] = [
      ["paste", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }],
      ["txt", { body: upload(text, "email.txt") }],
    ];
    let total = seeded.total;
    for (const [source, options] of requests) {
      const accepted = await fetch(url, { ...options, method: "POST" });
      expect(accepted.status).toBe(202);
      const result = emailAcceptedSchema.parse(await accepted.json());
      expect(result.processing.status).toBe("queued");
      expect(accepted.headers.get("location")).toBe(`/api/emails/${result.id}`);
      const detail = await fetch(origin + accepted.headers.get("location"));
      expect(detail.status).toBe(200);
      expect(emailRecordSchema.parse(await detail.json())).toMatchObject({ id: result.id, source, originalText: text });
      const newest = emailPageSchema.parse(await (await fetch(url + "?fromIndex=0&count=1")).json());
      expect(newest.total).toBe(++total);
      expect(newest.items.map(item => item.id)).toEqual([result.id]);
    }
    const empty = await fetch(url + "?fromIndex=999&count=20");
    expect(await empty.json()).toEqual({ items: [], total });
  });

  it("separates PDF export headers and preserves MIME content and attachment outcomes", async () => {
    const { url, repository } = await startApi();
    const pdf = readFileSync(new URL("./fixtures/payment-receipt.pdf", import.meta.url));
    const eml = [
      "From: finance@example.org", "To: review@example.org", "Date: 2026-07-15",
      "Subject: =?UTF-8?Q?R=C3=A9sum=C3=A9?=", "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="receipt"', "",
      "--receipt", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: quoted-printable",
      "", "Body: Caf=C3=A9 receipt.", "Second line.",
      "--receipt", "Content-Type: application/pdf", 'Content-Disposition: attachment; filename="receipt.pdf"',
      "Content-Transfer-Encoding: base64", "", pdf.toString("base64"),
      "--receipt", "Content-Type: text/plain", 'Content-Disposition: attachment; filename="notes.txt"',
      "", "Paid in full.",
      "--receipt", "Content-Type: image/png", 'Content-Disposition: attachment; filename="logo.png"',
      "", "Image data",
      "--receipt", "Content-Type: text/plain", 'Content-Disposition: attachment; filename="bad.txt"',
      "Content-Transfer-Encoding: base64", "", "/w==", "--receipt--", "",
    ].join("\r\n");
    const cases = [
      { filename: "receipt.PDF", data: new Uint8Array(pdf), source: "pdf", subject: "Payment receipt",
        body: "First page.\nSecond page." },
      { filename: "message.EML", data: eml, source: "eml", subject: "Résumé",
        body: "Body: Café receipt.\nSecond line." },
    ];
    for (const { filename, data, source, subject, body } of cases) {
      const response = await fetch(url, { method: "POST", body: upload(data, filename) });
      expect(response.status).toBe(202);
      const { id } = emailAcceptedSchema.parse(await response.json());
      const record = emailRecordSchema.parse(await (await fetch(url + "/" + id)).json());
      expect(record).toMatchObject({ id, source, processing: { status: "queued" },
        headers: { subject, sender: "finance@example.org", sentAt: "2026-07-15" } });
      expect(record.originalText.slice(record.bodyStart)).toBe(body);
      if (source === "pdf") expect(record.originalText).toContain("Subject: Payment receipt");
      expect((await repository.claimNextQueued())?.id).toBe(id);
      if (source === "eml") {
        expect(record.headers?.recipients).toEqual(["review@example.org"]);
        expect(record.attachments).toEqual([
          { filename: "receipt.pdf", status: "extracted", extractedText: expect.stringContaining("First page.\nSecond page.") },
          { filename: "notes.txt", status: "extracted", extractedText: "Paid in full." },
          { filename: "logo.png", status: "unsupported" },
          { filename: "bad.txt", status: "unreadable" },
        ]);
      }
    }
  });

  it("returns 413 for excessive decoded text even below the HTTP size limit", async () => {
    const { url } = await startApi();
    const response = await fetch(url, { method: "POST", body: upload("x".repeat(100_001), "mail.txt") });
    expect(response.status).toBe(413);
    expect(apiErrorSchema.parse(await response.json()).error.code).toBe("too_large");
    expect(await (await fetch(url)).json()).toEqual({ items: [], total: 0 });
  });

  it("validates pagination and reports a missing email", async () => {
    const { url } = await startApi();
    for (const query of ["count=-1", "fromIndex=1.5", "count=1&count=2", "count=", "count=abc"]) {
      const response = await fetch(`${url}?${query}`);
      expect(response.status).toBe(400);
      expect(apiErrorSchema.parse(await response.json()).error.code).toBe("invalid_pagination");
    }
    const missing = await fetch(url + "/missing");
    expect(missing.status).toBe(404);
    expect(apiErrorSchema.parse(await missing.json()).error.code).toBe("not_found");
  });

  it("rejects invalid, unsupported, or oversized submissions before insertion", async () => {
    const { url } = await startApi();
    const json = { "Content-Type": "application/json" };
    const twoFiles = upload("one", "a.txt");
    twoFiles.append("file", new Blob(["two"]), "b.txt");
    const large = "a".repeat(1024 * 1024);
    const cases: [RequestInit, number][] = [
      [{ headers: json, body: "{" }, 400],
      [{ headers: json, body: '{"text":"  "}' }, 400],
      [{ body: "plain text" }, 415],
      [{ headers: { "Content-Type": "multipart/form-data" }, body: "bad form" }, 400],
      [{ body: new FormData() }, 400],
      [{ body: twoFiles }, 400],
      [{ body: upload("pdf", "file.pdf") }, 400],
      [{ body: upload("not a message", "file.eml") }, 400],
      [{ body: upload("content", "file.docx") }, 415],
      [{ body: upload(new Uint8Array([255]), "mail.txt") }, 400],
      [{ headers: json, body: JSON.stringify({ text: large }) }, 413],
      [{ body: upload(large, "file.txt") }, 413],
    ];
    for (const [options, status] of cases) {
      const response = await fetch(url, { ...options, method: "POST" });
      expect(response.status).toBe(status);
      expect(apiErrorSchema.safeParse(await response.json()).success).toBe(true);
    }
    expect(await (await fetch(url)).json()).toEqual({ items: [], total: 0 });
  });

  it("logs unexpected failures and returns a generic server error", async () => {
    const { url, repository } = await startApi();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => { log.mockRestore(); });
    const failure = new Error("private storage details");
    vi.spyOn(repository, "listEmails").mockRejectedValueOnce(failure);
    const response = await fetch(url);
    expect(response.status).toBe(500);
    const { error } = apiErrorSchema.parse(await response.json());
    expect(error.code).toBe("internal_error");
    expect(error.message).not.toContain(failure.message);
    expect(log).toHaveBeenCalledWith(expect.any(String), failure);
  });
});
