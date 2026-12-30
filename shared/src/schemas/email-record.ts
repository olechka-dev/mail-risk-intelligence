import { z } from "zod";
import { extractionSchema, messageHeadersSchema } from "./extraction.js";
import { riskAnalysisSchema } from "./risk-analysis.js";

const text = z.string().trim().min(1);

function normalizeEvidence(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ");
}

export enum AttachmentIssue {
  Unsupported = "unsupported",
  Unreadable = "unreadable",
  Unavailable = "unavailable",
}

export const attachmentSchema = z.discriminatedUnion("status", [
  z.strictObject({ filename: text, status: z.literal("extracted"), extractedText: z.string().regex(/\S/) }),
  z.strictObject({
    filename: text, status: z.enum(AttachmentIssue),
    extractedText: z.undefined().optional(),
  }),
]);

export const processingStatusSchema = z.enum(["queued", "extracting", "assessing", "complete", "failed"]);

export const processingStateSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: processingStatusSchema.exclude(["failed"]) }),
  z.strictObject({
    status: z.literal("failed"),
    stage: z.enum(["extracting", "assessing"]),
    reason: text,
  }),
]);

export const emailRecordSchema = z.strictObject({
  id: text,
  source: z.enum(["seed", "paste", "txt", "pdf", "eml"]),
  seedId: text.optional(),
  receivedAt: z.iso.datetime({ offset: true }),
  originalText: z.string(),
  // Only custom text exports with an explicit Body: field need an offset.
  bodyStart: z.int().nonnegative().optional(),
  headers: messageHeadersSchema.partial().optional(),
  attachments: z.array(attachmentSchema),
  processing: processingStateSchema,
  extraction: extractionSchema.optional(),
  analysis: riskAnalysisSchema.optional(),
}).superRefine((record, ctx) => {
  if ((record.source === "seed") !== (record.seedId !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["seedId"], message: "Only seeded records must carry a seed ID" });
  }
  if (record.bodyStart !== undefined && record.bodyStart > record.originalText.length) {
    ctx.addIssue({ code: "custom", path: ["bodyStart"], message: "Body must start within the decoded message" });
  }
  const bodyText = record.originalText.slice(record.bodyStart);
  if (!bodyText.trim() && !record.attachments.some(file => file.status === "extracted")) {
    ctx.addIssue({ code: "custom", path: ["originalText"], message: "Provide message text or readable attachment text" });
  }

  const { processing } = record;
  const stage = processing.status === "failed" ? processing.stage : processing.status;
  const needsExtraction = stage === "assessing" || stage === "complete";
  if (needsExtraction !== (record.extraction !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["extraction"], message: "Extraction must match the processing stage" });
  }
  if ((stage === "complete") !== (record.analysis !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["analysis"], message: "Only completed records must carry a risk analysis" });
  }

  const facts = record.extraction?.facts;
  if (!facts?.length) return;

  const body = normalizeEvidence(bodyText);
  const attachments = new Map<string, string | undefined>();
  for (const { filename, extractedText } of record.attachments) {
    // A filename alone cannot identify the source when multiple attachments share it.
    const uniqueText = attachments.has(filename) ? undefined : extractedText;
    attachments.set(filename, uniqueText && normalizeEvidence(uniqueText));
  }

  for (const [index, { source, value }] of facts.entries()) {
    const path = ["extraction", "facts", index];
    const sourceText = source.kind === "body" ? body : attachments.get(source.filename);
    const quote = normalizeEvidence(source.text);
    const evidence = normalizeEvidence(value);
    if (!sourceText?.includes(quote)) {
      ctx.addIssue({
        code: "custom", path: [...path, "source"],
        message: "Quote must appear in the cited body or uniquely named attachment",
      });
    } else if (!quote.includes(evidence)) {
      ctx.addIssue({ code: "custom", path: [...path, "value"], 
        message: `Fact value must appear in the quoted text. \
        Quote:'${quote}'. \
        Fact value: '${evidence}'` 
      });
    }
  }
});

export type Attachment = z.infer<typeof attachmentSchema>;
export type ProcessingState = z.infer<typeof processingStateSchema>;
export type EmailRecord = z.infer<typeof emailRecordSchema>;
