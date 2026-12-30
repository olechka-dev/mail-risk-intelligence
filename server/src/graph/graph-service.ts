import { createHash } from "node:crypto";
import type { GraphEdge, GraphNode, KnowledgeGraph } from "@mail-risk-intelligence/shared";
import type { AnalysisReader } from "../contracts/email-repository.js";
import { resolveEntityKey } from "../domain/entity-resolver.js";

function globalId(prefix: string, ...parts: string[]): string {
  return prefix + "-" + createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
}

// Each email is visited once, so duplicates from that email are always adjacent in this list.
function addSource(item: GraphNode | GraphEdge, emailId: string) {
  if (item.sourceEmailIds.at(-1) !== emailId) item.sourceEmailIds.push(emailId);
}

export class GraphService {
  constructor(private readonly repository: AnalysisReader) {}

  getGraph(): KnowledgeGraph {
    const nodes = new Map<string, GraphNode>();
    const edges = new Map<string, GraphEdge>();
    const sourceEmails: KnowledgeGraph["sourceEmails"] = [];
    for (const email of this.repository.completedAnalyses()) {
      if (!email.entities.length) continue;
      sourceEmails.push({ id: email.id, subject: email.subject });
      const localIds = new Map<string, string>();
      for (const entity of email.entities) {
        const id = globalId("node", ...resolveEntityKey(entity, email.id));
        localIds.set(entity.id, id);
        const existing = nodes.get(id);
        if (existing) addSource(existing, email.id);
        else nodes.set(id, { ...entity, id, sourceEmailIds: [email.id] });
      }
      for (const relationship of email.relationships) {
        // Stored analyses have already passed the shared endpoint-reference validation.
        const fromId = localIds.get(relationship.fromId)!;
        const toId = localIds.get(relationship.toId)!;
        const id = globalId("edge", fromId, relationship.predicate, toId);
        const existing = edges.get(id);
        if (existing) addSource(existing, email.id);
        else edges.set(id, { ...relationship, id, fromId, toId, sourceEmailIds: [email.id] });
      }
    }
    return { nodes: [...nodes.values()], edges: [...edges.values()], sourceEmails };
  }
}
