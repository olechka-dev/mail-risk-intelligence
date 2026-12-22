import { z } from "zod";
import { emailSummarySchema } from "./email-page.js";
import { entitySchema, relationshipSchema } from "./risk-analysis.js";

const emailId = emailSummarySchema.shape.id;
const sourceEmailIds = z.array(emailId).min(1);
export const graphNodeSchema = entitySchema.extend({ sourceEmailIds });
export const graphEdgeSchema = relationshipSchema.extend({ id: entitySchema.shape.id, sourceEmailIds });
export const knowledgeGraphSchema = z.strictObject({
  nodes: z.array(graphNodeSchema),
  edges: z.array(graphEdgeSchema),
  sourceEmails: z.array(emailSummarySchema.pick({ id: true, subject: true })),
});

export type GraphNode = z.infer<typeof graphNodeSchema>;
export type GraphEdge = z.infer<typeof graphEdgeSchema>;
export type KnowledgeGraph = z.infer<typeof knowledgeGraphSchema>;
