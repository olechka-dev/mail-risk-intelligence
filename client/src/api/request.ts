import { apiErrorSchema } from "@mail-risk-intelligence/shared";

const base = new URL(import.meta.env.VITE_API_URL || "http://localhost:3000/api", window.location.origin);
if (base.pathname === "/") base.pathname = "/api";
const apiUrl = base.href.replace(/\/$/, "");

export async function request(path: string, options: RequestInit): Promise<unknown> {
  const response = await fetch(apiUrl + path, options);
  if (!response.ok) {
    const error = apiErrorSchema.safeParse(await response.json().catch(() => null));
    throw new Error(error.success ? error.data.error.message : `Request failed (HTTP ${response.status}).`);
  }
  return response.json();
}
