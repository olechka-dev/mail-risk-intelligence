import { emailAcceptedSchema, emailPageSchema, emailRecordSchema } from "@mail-risk-intelligence/shared";
import { request } from "./request";

const emailsUrl = "/emails";

export async function listEmails(fromIndex: number, count: number, signal: AbortSignal) {
  return emailPageSchema.parse(await request(`${emailsUrl}?fromIndex=${fromIndex}&count=${count}`, { signal }));
}

export async function getEmail(id: string, signal: AbortSignal) {
  return emailRecordSchema.parse(await request(`${emailsUrl}/${encodeURIComponent(id)}`, { signal }));
}

export async function addEmail(input: File | string) {
  const options: RequestInit = { method: "POST" };
  if (typeof input === "string") {
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify({ text: input });
  } else {
    const form = new FormData();
    form.append("file", input, input.name);
    options.body = form;
  }
  return emailAcceptedSchema.parse(await request(emailsUrl, options));
}
