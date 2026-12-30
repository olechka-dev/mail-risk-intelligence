import { z } from "zod";
import { emailRecordSchema } from "./email-record.js";

const pageIndex = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().nonnegative());

export const emailListQuerySchema = z.strictObject({
  fromIndex: pageIndex.default(0),
  count: pageIndex.default(20),
});

export const pasteEmailSchema = z.strictObject({
  text: z.string().regex(/\S/, "Provide nonblank email text."),
});

export const emailAcceptedSchema = z.strictObject({
  id: emailRecordSchema.shape.id,
  processing: emailRecordSchema.shape.processing,
});

export const apiErrorCodeSchema = z.enum([
  "invalid_input", "invalid_pagination", "not_found", "too_large", "unsupported_format", "internal_error",
]);

export const apiErrorSchema = z.strictObject({
  error: z.strictObject({ code: apiErrorCodeSchema, message: z.string() }),
});

export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

export type PasteEmail = z.infer<typeof pasteEmailSchema>;
export type EmailAccepted = z.infer<typeof emailAcceptedSchema>;
export type ApiError = z.infer<typeof apiErrorSchema>;
