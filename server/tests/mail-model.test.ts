import { readFileSync } from "node:fs";
import {
  emailRecordSchema, extractionSchema, processingStateSchema, 
  riskAnalysisSchema, seedMailboxSchema,
  type EmailRecord, type Extraction, type RiskAnalysis,
} from "@mail-risk-intelligence/shared";
import { describe, expect, it } from "vitest";

const email: EmailRecord = {
  id: "email-1",
  source: "paste",
  receivedAt: "2026-06-02T08:14:00Z",
  originalText: "Please see the invoice.",
  attachments: [{ filename: "invoice.pdf", status: "extracted", extractedText: "Use account 00123." }],
  processing: { status: "queued" },
};

const extraction: Extraction = {
  sender: null, recipients: null, sentAt: null, subject: null,
  summary: "The attachment supplies payment details.",
  facts: [{
    kind: "account", value: "00123",
    source: { kind: "attachment", filename: "invoice.pdf", text: "Use account 00123." },
  }],
};

const analysis: RiskAnalysis = {
  level: "none", rationale: "The message supplies ordinary payment details.", tags: [],
  entities: [
    { id: "company", kind: "organization", label: "Supplier" },
    { id: "account", kind: "account", label: "00123" },
  ],
  relationships: [{ fromId: "company", predicate: "uses_account", toId: "account" }],
};

describe("shared mail contracts", () => {
  it("accepts the supplied seed file in its original field format", () => {
    const path = new URL("../data/mock_mailbox_data.json", import.meta.url);
    const { emails } = seedMailboxSchema.parse(JSON.parse(readFileSync(path, "utf8")));
    expect(emails.length).toBeGreaterThan(0);
    expect(emails.flatMap(row => row.attachments).some(file => file.extracted_text)).toBe(true);
  });

  it("preserves original text, attachment evidence, and leading zeros in identifiers", () => {
    const complete = {
      ...email, originalText: "  Please see the invoice.\n",
      processing: { status: "complete" }, extraction, analysis,
    };
    expect(emailRecordSchema.parse(complete)).toEqual(complete);
  });

  it("accepts attachment-only messages and requires a stable ID for seeds", () => {
    const seed = { ...email, source: "seed", originalText: "", seedId: "E001" };
    expect(emailRecordSchema.safeParse(seed).success).toBe(true);
    expect(emailRecordSchema.safeParse({ ...seed, seedId: undefined }).success).toBe(false);
    expect(emailRecordSchema.safeParse({ ...seed, attachments: [] }).success).toBe(false);
    expect(emailRecordSchema.safeParse({ ...seed, bodyStart: 1 }).success).toBe(false);
  });

  it("requires each extracted fact to identify its evidence", () => {
    const fact = { kind: "statement", value: "see the invoice", source: { kind: "body", text: "Please see the invoice." } };
    expect(extractionSchema.safeParse({ ...extraction, facts: [fact] }).success).toBe(true);
    expect(extractionSchema.safeParse({ ...extraction, facts: [{ ...fact, source: { kind: "body" } }] }).success).toBe(false);
    expect(emailRecordSchema.safeParse({
      ...email, attachments: [], extraction, processing: { status: "assessing" },
    }).success).toBe(false);
  });

  it("matches body and attachment evidence across case and whitespace changes without rewriting it", () => {
    const record = {
      ...email, processing: { status: "assessing" },
      originalText: "Please   SEE\tthe\r\ninvoice.",
      attachments: [{ filename: "invoice.pdf", status: "extracted", extractedText: "Use\naccount   00123." }],
      extraction: { ...extraction, facts: [
        { kind: "statement", value: "SEE  THE invoice", source: { kind: "body", text: "please see the invoice" } },
        { kind: "account", value: "00123", source: { kind: "attachment", filename: "invoice.pdf", text: "ACCOUNT 00123" } },
      ] },
    };
    expect(emailRecordSchema.parse(record)).toEqual(record);
  });

  it.each([
    ["unreadable", [{ filename: "invoice.pdf", status: "unreadable" }]],
    ["blank", [{ filename: "invoice.pdf", status: "extracted", extractedText: " \n " }]],
    ["ambiguous", [...email.attachments, ...email.attachments]],
    ["wrong", [{ filename: "invoice.pdf", status: "extracted", extractedText: "Another invoice" },
      { filename: "other.pdf", status: "extracted", extractedText: "Use account 00123." }]],
  ] as const)("rejects attachment evidence when the cited file is %s", (_, attachments) => {
    expect(emailRecordSchema.safeParse({
      ...email, attachments, extraction, processing: { status: "assessing" },
    }).success).toBe(false);
  });

  it("rejects duplicate entity IDs and missing relationship endpoints", () => {
    const duplicate = { ...analysis, entities: [...analysis.entities, analysis.entities[0]] };
    expect(riskAnalysisSchema.safeParse(duplicate).success).toBe(false);
    for (const endpoint of ["fromId", "toId"]) {
      const relationships = [{ ...analysis.relationships[0], [endpoint]: "unknown" }];
      expect(riskAnalysisSchema.safeParse({ ...analysis, relationships }).success).toBe(false);
    }
  });

  it("requires precisely the outputs available at each processing stage", () => {
    const states = [
      { processing: { status: "queued" }, needsExtraction: false, needsAnalysis: false },
      { processing: { status: "extracting" }, needsExtraction: false, needsAnalysis: false },
      { processing: { status: "failed", stage: "extracting", reason: "Timeout" }, needsExtraction: false, needsAnalysis: false },
      { processing: { status: "assessing" }, needsExtraction: true, needsAnalysis: false },
      { processing: { status: "failed", stage: "assessing", reason: "Timeout" }, needsExtraction: true, needsAnalysis: false },
      { processing: { status: "complete" }, needsExtraction: true, needsAnalysis: true },
    ];
    for (const { processing, needsExtraction, needsAnalysis } of states) {
      for (const hasExtraction of [true, false]) {
        for (const hasAnalysis of [true, false]) {
          const record = {
            ...email, processing,
            extraction: hasExtraction ? extraction : undefined,
            analysis: hasAnalysis ? analysis : undefined,
          };
          expect(emailRecordSchema.safeParse(record).success).toBe(
            hasExtraction === needsExtraction && hasAnalysis === needsAnalysis,
          );
        }
      }
    }
    expect(processingStateSchema.safeParse({ status: "failed", stage: "assessing" }).success).toBe(false);
  });
});
