import { createHash } from "node:crypto";
import type { Entity, GraphEdge, GraphNode, KnowledgeGraph } from "@mail-risk-intelligence/shared";
import type { EmailRepository } from "../storage/email-repository.js";

function globalId(prefix: string, ...parts: string[]): string {
  return prefix + "-" + createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
}

function nodeId(entity: Entity, emailId: string): string {
  const { kind, id } = entity;
  const label = entity.label.normalize("NFC").trim().replace(/\s+/gu, " ");
  const mailbox = /^(?:[^<>]*<([^\s<>@]+@[^\s<>@]+)>|([^\s<>@]+@[^\s<>@]+))$/.exec(label);
  if (kind !== "amount" && mailbox) {
    return globalId("node", kind, "email", (mailbox[1] ?? mailbox[2]).toLowerCase());
  }
  if (kind === "account") {
    // Match structured account identifiers conservatively; descriptions and masked suffixes stay local.
    const identifier = label.replace(/^(?:account(?: number)?|acct|iban)[:#\s]+/i, "");
    const number = identifier.replace(/[ -]/g, "");
    const fullNumber = /^\d+(?:[ -]\d+)*$/.test(identifier) && number.length >= 5;
    const iban = /^[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9])+$/i.test(identifier)
      && number.length >= 15 && number.length <= 34 && !/x{2,}/i.test(number);
    if (fullNumber || iban) {
      return globalId("node", kind, "account", number.toUpperCase());
    }
    const accountCode = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/i.test(identifier)
      && /\d/.test(identifier) && !/(?:^x|xx|x\d|\dx|last|ending|suffix|mask|redact|hidden|partial)/i.test(identifier);
    if (accountCode) return globalId("node", kind, "code", identifier);
  }
  if (kind === "account" || kind === "amount") return globalId("node", kind, "local", emailId, id);
  return globalId("node", kind, "label", kind === "organization" ? label.toLowerCase() : label);
}

// Each email is visited once, so duplicates from that email are always adjacent in this list.
function addSource(item: GraphNode | GraphEdge, emailId: string) {
  if (item.sourceEmailIds.at(-1) !== emailId) item.sourceEmailIds.push(emailId);
}

export class GraphService {
  constructor(private readonly repository: Pick<EmailRepository, "completedAnalyses">) {}

  getGraph(): KnowledgeGraph {
    const nodes = new Map<string, GraphNode>();
    const edges = new Map<string, GraphEdge>();
    const sourceEmails: KnowledgeGraph["sourceEmails"] = [];
    for (const email of this.repository.completedAnalyses()) {
      if (!email.entities.length) continue;
      sourceEmails.push({ id: email.id, subject: email.subject });
      const localIds = new Map<string, string>();
      for (const entity of email.entities) {
        const id = nodeId(entity, email.id);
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
