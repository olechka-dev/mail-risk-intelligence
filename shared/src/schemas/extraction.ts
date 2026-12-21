import { z } from "zod";

const text = z.string().trim().min(1);
const sentDate = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);

export const messageHeadersSchema = z.strictObject({
  sender: text.nullable(),
  recipients: z.array(text).nullable(),
  sentAt: sentDate.nullable(),
  subject: text.nullable(),
});

export const extractedFactSchema = z.strictObject({
  kind: z.enum(["amount", "date", "account", "reference", "statement"]),
  value: text,
  source: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("body"), text }),
    z.strictObject({ kind: z.literal("attachment"), filename: text, text }),
  ]),
});

export const extractionSchema = messageHeadersSchema.extend({
  summary: text,
  facts: z.array(extractedFactSchema),
});

export type MessageHeaders = z.infer<typeof messageHeadersSchema>;
export type ExtractedFact = z.infer<typeof extractedFactSchema>;
export type Extraction = z.infer<typeof extractionSchema>;
