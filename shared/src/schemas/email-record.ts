import { z } from "zod";
import { extractionSchema, messageHeadersSchema } from "./extraction.js";
import { riskAnalysisSchema } from "./risk-analysis.js";

const text = z.string().trim().min(1);

export const attachmentSchema = z.strictObject({
  filename: text,
  extractedText: z.string().optional(),
});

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
  headers: messageHeadersSchema.partial().optional(),
  attachments: z.array(attachmentSchema),
  processing: processingStateSchema,
  extraction: extractionSchema.optional(),
  analysis: riskAnalysisSchema.optional(),
}).superRefine((record, ctx) => {
  if ((record.source === "seed") !== (record.seedId !== undefined)) {
    ctx.addIssue({ code: "custom", path: ["seedId"], message: "Only seeded records must carry a seed ID" });
  }
  if (!record.originalText.trim() && !record.attachments.some(file => file.extractedText?.trim())) {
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

  const filenames = new Set(record.attachments.map(file => file.filename));
  for (const [index, fact] of (record.extraction?.facts ?? []).entries()) {
    if (fact.source.kind === "attachment" && !filenames.has(fact.source.filename)) {
      ctx.addIssue({
        code: "custom", path: ["extraction", "facts", index, "source", "filename"],
        message: "Fact source must name an attachment in this email",
      });
    }
  }
});

export type Attachment = z.infer<typeof attachmentSchema>;
export type ProcessingState = z.infer<typeof processingStateSchema>;
export type EmailRecord = z.infer<typeof emailRecordSchema>;
