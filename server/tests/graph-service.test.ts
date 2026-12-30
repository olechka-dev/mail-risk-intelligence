import { describe, expect, it } from "vitest";
import {
  knowledgeGraphSchema, type Entity, type EmailRecord, type Relationship,
} from "@mail-risk-intelligence/shared";
import { GraphService } from "../src/graph/graph-service.js";
import type { IngestionWriter } from "../src/contracts/email-repository.js";
import { InMemoryEmailRepository } from "../src/storage/in-memory-email-repository.js";

function queued(id: string): EmailRecord {
  return { id, source: "paste", originalText: "Message", attachments: [],
    receivedAt: "2026-07-01T08:00:00Z", processing: { status: "queued" } };
}
const extraction = { subject: "Receipt", sender: null, recipients: null, sentAt: null, summary: "Receipt", facts: [] };
function complete(repo: IngestionWriter, id: string, entities: Entity[], relationships: Relationship[] = []) {
  repo.insertOrReturnExisting({ ...queued(id), processing: { status: "complete" }, extraction,
    analysis: { level: "none", rationale: "Routine", tags: [], entities, relationships } });
}

describe("GraphService", () => {
  it("merges exact typed identifiers and keeps amounts and partial accounts local", () => {
    const repo = new InMemoryEmailRepository();
    const entities: Entity[] = [
      { id: "o", kind: "organization", label: "River Bank" },
      { id: "p", kind: "person", label: "Alex <A@Example.org>" },
      { id: "l", kind: "location", label: "River Bank" },
      { id: "a", kind: "account", label: "0012 3456" },
      { id: "m", kind: "amount", label: "$52" },
      { id: "x", kind: "account", label: "XXXX-3456" },
      { id: "y", kind: "account", label: "ending in 3456" },
      { id: "z", kind: "account", label: "••••3456" },
    ];
    complete(repo, "one", entities);
    complete(repo, "two", [
      { ...entities[0], label: " RIVER   BANK " }, { ...entities[1], label: "a@example.ORG" },
      entities[2], { ...entities[3], label: "00123456" }, ...entities.slice(4),
      { id: "other", kind: "organization", label: "River Banks" },
    ]);
    const graph = new GraphService(repo).getGraph();
    expect(graph.nodes).toHaveLength(13);
    expect(new Set(graph.nodes.map(n => n.id)).size).toBe(13);
    expect(graph.nodes.filter(n => n.sourceEmailIds.length === 2).map(n => n.kind))
      .toEqual(["organization", "person", "location", "account"]);
    for (const { label } of entities.slice(4)) {
      expect(graph.nodes.filter(n => n.label === label).map(n => n.sourceEmailIds)).toEqual([["one"], ["two"]]);
    }
  });

  it("keeps namesakes and their relationships separate even when they contact the same organization", () => {
    const repo = new InMemoryEmailRepository();
    for (const emailId of ["one", "two"]) {
      complete(repo, emailId, [
        { id: "p", kind: "person", label: "Sam" },
        { id: "o", kind: "organization", label: "Desk" },
      ], [{ fromId: "p", predicate: "contacts", toId: "o" }]);
    }

    const { nodes, edges } = new GraphService(repo).getGraph();
    const people = nodes.filter(node => node.kind === "person");
    const org = nodes.find(node => node.kind === "organization")!;
    expect(people.map(person => person.sourceEmailIds)).toEqual([["one"], ["two"]]);
    expect(org.sourceEmailIds).toEqual(["one", "two"]);
    expect(edges).toHaveLength(2);
    for (const person of people) {
      expect(edges).toContainEqual({
        id: expect.any(String), fromId: person.id, predicate: "contacts", toId: org.id, sourceEmailIds: person.sourceEmailIds,
      });
    }
  });

  it("remaps reused local IDs and deduplicates only identical directed edges with their sources", () => {
    const repo = new InMemoryEmailRepository();
    const person: Entity = { id: "1", kind: "person", label: "Sam <sam@example.org>" };
    const org: Entity = { id: "2", kind: "organization", label: "Desk" };
    const request = { fromId: "1", predicate: "contacts", toId: "2" };
    complete(repo, "one", [person, org, { ...org, id: "3" }], [request, { ...request, toId: "3" }]);
    complete(repo, "two", [{ ...person, id: "2", label: "SAM@example.org" }, { ...org, id: "1" }], [
      { ...request, fromId: "2", toId: "1" }, request, { ...request, predicate: "pays" },
    ]);
    const service = new GraphService(repo);
    const graph = knowledgeGraphSchema.parse(service.getGraph());
    const [p, o] = graph.nodes;
    expect(graph.nodes.map(n => n.sourceEmailIds)).toEqual([["one", "two"], ["one", "two"]]);
    expect(graph.edges).toEqual([
      { id: expect.any(String), fromId: p.id, predicate: "contacts", toId: o.id, sourceEmailIds: ["one", "two"] },
      { id: expect.any(String), fromId: o.id, predicate: "contacts", toId: p.id, sourceEmailIds: ["two"] },
      { id: expect.any(String), fromId: o.id, predicate: "pays", toId: p.id, sourceEmailIds: ["two"] },
    ]);
    expect(new Set(graph.edges.map(e => e.id)).size).toBe(3);
    expect(graph.sourceEmails.map(e => e.id)).toEqual(["one", "two"]);
    expect(service.getGraph()).toEqual(graph);
  });

  it("merges complete account codes and formatted IBANs but keeps ambiguous suffixes separate", () => {
    const repo = new InMemoryEmailRepository();
    for (const id of ["one", "two"]) {
      complete(repo, id, [
        { id: "code", kind: "account", label: "ACCT-7049" },
        { id: "iban", kind: "account", label: id === "one" ? "GB82 WEST 1234 5698 7654 32" : "GB82WEST12345698765432" },
        { id: "suffix", kind: "account", label: "7049" },
      ]);
    }
    const graph = new GraphService(repo).getGraph();
    expect(graph.nodes.map(n => n.sourceEmailIds)).toEqual([["one", "two"], ["one", "two"], ["one"], ["two"]]);
  });

  it("excludes queued, in-progress and failed records and picks up a newly completed analysis", () => {
    const repo = new InMemoryEmailRepository();
    const service = new GraphService(repo);
    repo.insertOrReturnExisting(queued("q"));
    repo.insertOrReturnExisting({ ...queued("x"), processing: { status: "extracting" } });
    repo.insertOrReturnExisting({ ...queued("a"), processing: { status: "assessing" }, extraction });
    repo.insertOrReturnExisting({ ...queued("f"), extraction,
      processing: { status: "failed", stage: "assessing", reason: "Timeout" } });
    expect(service.getGraph()).toEqual({ nodes: [], edges: [], sourceEmails: [] });
    repo.saveAnalysis("a", { level: "low", rationale: "Review", tags: [], relationships: [],
      entities: [{ id: "1", kind: "organization", label: "Desk" }] });
    expect(service.getGraph().nodes[0].sourceEmailIds).toEqual(["a"]);
    expect(service.getGraph().sourceEmails).toEqual([{ id: "a", subject: "Receipt" }]);
  });

  it("returns a valid empty graph for an empty mailbox", () => {
    expect(knowledgeGraphSchema.parse(new GraphService(new InMemoryEmailRepository()).getGraph()))
      .toEqual({ nodes: [], edges: [], sourceEmails: [] });
  });
});
