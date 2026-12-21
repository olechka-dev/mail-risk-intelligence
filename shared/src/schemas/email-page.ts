import { z } from "zod";
import { emailRecordSchema, processingStatusSchema } from "./email-record.js";
import { messageHeadersSchema } from "./extraction.js";
import { riskAnalysisSchema } from "./risk-analysis.js";

export const emailSummarySchema = messageHeadersSchema.pick({
  sender: true, subject: true, sentAt: true,
}).extend({
  id: emailRecordSchema.shape.id,
  receivedAt: emailRecordSchema.shape.receivedAt,
  processingStatus: processingStatusSchema,
  riskLevel: riskAnalysisSchema.shape.level.nullable(),
});

export const emailPageSchema = z.strictObject({
  items: z.array(emailSummarySchema),
  total: z.number().int().nonnegative(),
});

export type EmailSummary = z.infer<typeof emailSummarySchema>;
export type EmailPage = z.infer<typeof emailPageSchema>;
