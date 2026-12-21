import { z } from "zod";

const text = z.string().trim().min(1);

export const entitySchema = z.strictObject({
  id: text,
  kind: z.enum(["person", "organization", "amount", "account", "location"]),
  label: text,
});

export const relationshipSchema = z.strictObject({
  fromId: text,
  predicate: text,
  toId: text,
});

export const riskAnalysisSchema = z.strictObject({
  level: z.enum(["none", "low", "medium", "high"]),
  rationale: text,
  tags: z.array(text),
  entities: z.array(entitySchema),
  relationships: z.array(relationshipSchema),
}).superRefine(({ entities, relationships }, ctx) => {
  const ids = new Set<string>();
  for (const [index, entity] of entities.entries()) {
    if (ids.has(entity.id)) {
      ctx.addIssue({ code: "custom", path: ["entities", index, "id"], message: "Duplicate entity ID" });
    }
    ids.add(entity.id);
  }
  for (const [index, edge] of relationships.entries()) {
    for (const endpoint of ["fromId", "toId"] as const) {
      if (!ids.has(edge[endpoint])) {
        ctx.addIssue({
          code: "custom", path: ["relationships", index, endpoint],
          message: "Relationship endpoint must identify an entity in this email",
        });
      }
    }
  }
});

export type Entity = z.infer<typeof entitySchema>;
export type Relationship = z.infer<typeof relationshipSchema>;
export type RiskAnalysis = z.infer<typeof riskAnalysisSchema>;
