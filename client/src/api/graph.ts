import { knowledgeGraphSchema } from "@mail-risk-intelligence/shared";
import { request } from "./request";

export async function getGraph(signal: AbortSignal) {
  return knowledgeGraphSchema.parse(await request("/graph", { signal }));
}
