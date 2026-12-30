import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { captureLogs } from "./capture-logs.js";
import { IngestionService } from "../src/ingestion/ingestion-service.js";
import { SeedInitializer } from "../src/ingestion/seed-initializer.js";
import { InMemoryEmailRepository } from "../src/storage/in-memory-email-repository.js";

const created = { outcome: "created", id: "record", processing: { status: "queued" } } as const;
const emptySummary = { created: 0, existing: 0, rejected: 0 };

function setup() {
  const { log, entries } = captureLogs();
  const ingest = vi.fn<IngestionService["ingest"]>().mockResolvedValue(created);
  return { initializer: new SeedInitializer({ ingest }, log), ingest, entries };
}

async function mailboxFile(content: string) {
  const path = join(tmpdir(), `seed-${randomUUID()}.json`);
  await writeFile(path, content, { encoding: "utf8", flag: "wx" });
  onTestFinished(() => unlink(path));
  return path;
}

describe("SeedInitializer", () => {
  it("submits rows in order and continues after both invalid rows and unexpected failures", async () => {
    const { initializer, ingest, entries } = setup();
    const rows = [{ id: "a" }, null, { id: "b" }, { id: "c" }, { id: "d" }];
    const path = await mailboxFile(JSON.stringify({ emails: rows }));
    const invalid = new Error("Invalid row");
    const failure = new Error("Writer unavailable");
    ingest.mockResolvedValueOnce(created)
      .mockRejectedValueOnce(invalid)
      .mockResolvedValueOnce({ ...created, outcome: "existing" })
      .mockImplementationOnce(() => { throw failure; });

    expect(await initializer.initialize(path)).toEqual({ created: 2, existing: 1, rejected: 2 });
    expect(ingest.mock.calls).toEqual(rows.map(row => [{ kind: "seed", row }]));
    expect(entries.filter(entry => entry.event === "seed.failed")).toMatchObject([
      { stage: "seed.ingest", index: 1, error: { message: invalid.message } },
      { stage: "seed.ingest", index: 3, error: { message: failure.message } },
    ]);
  });

  it("ingests the configured fixture into the repository and preserves the queue on reimport", async () => {
    const { log, entries } = captureLogs();
    const repository = new InMemoryEmailRepository();
    const initializer = new SeedInitializer(new IngestionService(repository, log), log);
    const path = "data/mock_mailbox_data.json";
    expect(await initializer.initialize(path)).toEqual({ created: 10, existing: 0, rejected: 0 });
    expect(await initializer.initialize(path)).toEqual({ created: 0, existing: 10, rejected: 0 });
    const page = await repository.listEmails(0, 10);
    expect(page.total).toBe(10);
    for (const email of page.items.reverse()) {
      const claimed = await repository.claimNextQueued();
      expect(claimed?.id).toBe(email.id);
      expect(entries).toContainEqual(expect.objectContaining({ emailId: email.id, outcome: "created" }));
    }
    expect(await repository.claimNextQueued()).toBeNull();
  });

  it("reports missing configuration and unreadable files", async () => {
    const { initializer, ingest, entries } = setup();
    expect(await initializer.initialize()).toEqual(emptySummary);
    expect(await initializer.initialize("   ")).toEqual(emptySummary);
    expect(entries[0].msg).toContain("SEED_MAILBOX_PATH");
    const missing = join(tmpdir(), `absent-${randomUUID()}.json`);
    expect(await initializer.initialize(missing)).toEqual(emptySummary);
    expect(entries.at(-1)).toMatchObject({ stage: "seed.read", error: { code: "ENOENT" } });
    expect(ingest).not.toHaveBeenCalled();
  });

  it.each([
    ["", "parse JSON"], ["{bad", "parse JSON"], ["null", "emails array"],
    ["{}", "emails array"], ['{"emails":{}}', "emails array"],
  ])("reports invalid file content %j", async (content, diagnostic) => {
    const { initializer, ingest, entries } = setup();
    expect(await initializer.initialize(await mailboxFile(content))).toEqual(emptySummary);
    expect(entries[0].msg).toContain(diagnostic);
    expect(ingest).not.toHaveBeenCalled();
  });

  it("accepts a UTF-8 mailbox with a BOM and an empty emails array", async () => {
    const { initializer, ingest, entries } = setup();
    expect(await initializer.initialize(await mailboxFile('\uFEFF{"emails":[]}'))).toEqual(emptySummary);
    expect(entries).toHaveLength(0);
    expect(ingest).not.toHaveBeenCalled();
  });
});
