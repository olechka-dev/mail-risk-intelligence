import { apiErrorSchema, emailAcceptedSchema, emailPageSchema, emailRecordSchema } from "@mail-risk-intelligence/shared";

const base = new URL(import.meta.env.VITE_API_URL || "http://localhost:3000/api", window.location.origin);
if (base.pathname === "/") base.pathname = "/api";
const emailsUrl = base.href.replace(/\/$/, "") + "/emails";

async function request(url: string, options: RequestInit): Promise<unknown> {
  const response = await fetch(url, options);
  if (!response.ok) {
    const error = apiErrorSchema.safeParse(await response.json().catch(() => null));
    throw new Error(error.success ? error.data.error.message : `Request failed (HTTP ${response.status}).`);
  }
  return response.json();
}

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
