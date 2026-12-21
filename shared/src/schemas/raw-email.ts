import { z } from "zod";

const text = z.string().trim().min(1);

export const rawEmailSchema = z.object({
  id: text,
  from: text,
  to: z.array(text),
  date: z.iso.datetime({ offset: true }),
  subject: z.string(),
  body: z.string(),
  attachments: z.array(z.object({
    filename: text,
    extracted_text: z.string().optional(),
  })),
});

export const seedMailboxSchema = z.object({ emails: z.array(rawEmailSchema) });

export type SeedEmail = z.infer<typeof rawEmailSchema>;
export type SeedMailbox = z.infer<typeof seedMailboxSchema>;
