import { emailPageSchema, type EmailRecord, type Extraction } from "@mail-risk-intelligence/shared";
import { describe, expect, it } from "vitest";
import { IngestionService } from "../src/ingestion/ingestion-service.js";
import { InMemoryEmailRepository } from "../src/storage/in-memory-email-repository.js";
import { captureLogs } from "./capture-logs.js";

function email(id: string, fields: Partial<EmailRecord> = {}): EmailRecord {
  return {
    id, source: "paste", originalText: "Message", receivedAt: "2026-06-01T10:00:00Z",
    attachments: [], processing: { status: "queued" }, ...fields,
  };
}

const extraction: Extraction = {
  sender: "Sam", recipients: [], subject: "From extraction", sentAt: "2026-05-01",
  summary: "An ordinary message.", facts: [],
};

describe("InMemoryEmailRepository", () => {
  it("deduplicates simultaneous seed imports and preserves state and order on reimport", async () => {
    const repo = new InMemoryEmailRepository();
    const service = new IngestionService(repo, captureLogs().log);
    const row = {
      id: "seed-1", from: "Sam", to: [], subject: "Original", date: "2026-05-01T00:00:00Z",
      body: "Message", attachments: [],
    };
    const ingestSeed = () => service.ingest({ kind: "seed", row });
    const [first, duplicate] = await Promise.all([ingestSeed(), ingestSeed()]);
    expect(duplicate).toEqual({ ...first, outcome: "existing" });
    const paste = await service.ingest({ kind: "paste", text: "Message" });
    expect((await repo.claimNextQueued())?.id).toBe(first.id);
    expect(await ingestSeed()).toEqual({ id: first.id, outcome: "existing", processing: { status: "extracting" } });
    const page = await repo.listEmails(0, 10);
    expect(page.total).toBe(2);
    expect(page.items.map(item => item.id)).toEqual([paste.id, first.id]);
    expect((await repo.claimNextQueued())?.id).toBe(paste.id);
    expect(await repo.claimNextQueued()).toBeNull();
  });

  it("claims each queued record once in insertion order even with overlapping polls", async () => {
    const repo = new InMemoryEmailRepository();
    repo.insertOrReturnExisting(email("first"));
    repo.insertOrReturnExisting(email("second", { receivedAt: "2020-01-01T00:00:00Z" }));
    const [a, b, empty] = await Promise.all([repo.claimNextQueued(), repo.claimNextQueued(), repo.claimNextQueued()]);
    expect([a?.id, b?.id, empty]).toEqual(["first", "second", null]);
    for (const record of [a!, b!]) {
      expect(record.processing.status).toBe("extracting");
      expect(await repo.getById(record.id)).toEqual(record);
    }
  });

  it("pages through all statuses newest insertion first and projects inbox fields", async () => {
    const repo = new InMemoryEmailRepository();
    const records = [
      email("queued"),
      email("extracting", { processing: { status: "extracting" } }),
      email("assessing", { processing: { status: "assessing" }, extraction }),
      email("failed", { processing: { status: "failed", stage: "extracting", reason: "Timeout" } }),
      email("complete", {
        receivedAt: "2020-01-01T00:00:00Z", processing: { status: "complete" },
        headers: { subject: "Original subject" }, extraction,
        analysis: { level: "none", rationale: "Routine.", tags: [], entities: [], relationships: [] },
      }),
    ];
    for (const record of records) repo.insertOrReturnExisting(record);
    const first = emailPageSchema.parse(await repo.listEmails(0, 2));
    expect(first.total).toBe(5);
    expect(first.items[0]).toEqual({
      id: "complete", sender: "Sam", subject: "Original subject", sentAt: "2026-05-01",
      receivedAt: "2020-01-01T00:00:00Z", processingStatus: "complete", riskLevel: "none",
    });
    expect(first.items[1]).toMatchObject({ id: "failed", processingStatus: "failed", sender: null, riskLevel: null });
    const rest = await repo.listEmails(2, 100);
    expect(rest.items.map(item => item.processingStatus)).toEqual(["assessing", "extracting", "queued"]);
    expect((await repo.claimNextQueued())?.id).toBe("queued");
    expect(await repo.claimNextQueued()).toBeNull();
  });

  it("returns empty pages with the total and rejects invalid pagination", async () => {
    const repo = new InMemoryEmailRepository();
    expect(await repo.listEmails(0, 10)).toEqual({ items: [], total: 0 });
    repo.insertOrReturnExisting(email("a"));
    for (const [offset, count] of [[0, 0], [1, 1], [500, 2]]) {
      expect(await repo.listEmails(offset, count)).toEqual({ items: [], total: 1 });
    }
    for (const invalid of [-1, 0.5, Infinity, NaN]) {
      await expect(repo.listEmails(invalid, 1)).rejects.toThrow(RangeError);
      await expect(repo.listEmails(0, invalid)).rejects.toThrow(RangeError);
    }
  });

  it("rejects invalid records and conflicting IDs before changing storage or indexes", async () => {
    const repo = new InMemoryEmailRepository();
    repo.insertOrReturnExisting(email("a"));
    expect(() => repo.insertOrReturnExisting(email("bad", { originalText: "" }))).toThrow();
    expect(() => repo.insertOrReturnExisting(email("a", { source: "seed", seedId: "s" }))).toThrow("Email ID already exists: a");
    expect(await repo.getById("bad")).toBeNull();
    expect((await repo.listEmails(0, 1)).total).toBe(1);
    expect((await repo.claimNextQueued())?.id).toBe("a");
    expect(await repo.claimNextQueued()).toBeNull();
    expect(repo.insertOrReturnExisting(email("b", { source: "seed", seedId: "s" })).outcome).toBe("created");
  });

  it("checks evidence before committing and isolates saved facts from the assessment input", async () => {
    const repo = new InMemoryEmailRepository();
    repo.insertOrReturnExisting(email("a"));
    const claimed = await repo.claimNextQueued();
    const result: Extraction = { ...extraction, facts: [
      { kind: "statement", value: "Message", source: { kind: "body", text: "Message never sent" } },
    ] };
    expect(() => repo.saveExtraction("a", result)).toThrow();
    expect(await repo.getById("a")).toEqual(claimed);

    result.facts[0].source.text = "Message";
    repo.saveExtraction("a", result);
    result.facts[0].value = "Changed by caller";
    expect((await repo.getById("a"))?.extraction?.facts[0].value).toBe("Message");
  });

  it("isolates stored data from inputs and returned snapshots", async () => {
    const repo = new InMemoryEmailRepository();
    const input = email("a", { headers: { recipients: ["Sam"] } });
    const result = repo.insertOrReturnExisting(input);
    input.headers!.recipients!.push("Other");
    result.processing.status = "complete";
    const snapshot = (await repo.getById("a"))!;
    expect(snapshot.headers?.recipients).toEqual(["Sam"]);
    expect(snapshot.processing.status).toBe("queued");
    snapshot.headers!.recipients!.push("Other");
    const claimed = (await repo.claimNextQueued())!;
    claimed.processing.status = "queued";
    expect(await repo.getById("a")).toMatchObject({ headers: { recipients: ["Sam"] }, processing: { status: "extracting" } });
    repo.saveExtraction("a", extraction);
    repo.saveAnalysis("a", {
      level: "none", rationale: "Routine.", tags: [], relationships: [],
      entities: [{ id: "p", kind: "person", label: "Sam" }],
    });
    const [graphRecord] = [...repo.completedAnalyses()];
    graphRecord.entities[0].label = "Changed";
    expect((await repo.getById("a"))?.analysis?.entities[0].label).toBe("Sam");
  });
});
