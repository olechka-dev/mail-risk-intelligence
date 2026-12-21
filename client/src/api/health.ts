import { healthSchema, type Health } from "@mail-risk-intelligence/shared";

const apiUrl = import.meta.env.VITE_API_URL;

export async function getHealth(signal: AbortSignal): Promise<Health> {
  const response = await fetch(`${apiUrl}/health`, { signal });
  if (!response.ok) throw new Error(`Health request failed (${response.status})`);
  return healthSchema.parse(await response.json());
}
