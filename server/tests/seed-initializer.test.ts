import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { IngestionService } from "../src/ingestion/ingestion-service.js";
import { SeedInitializer } from "../src/ingestion/seed-initializer.js";
import { EmailRepository } from "../src/storage/email-repository.js";

const created = { outcome: "created", id: "record", processing: { status: "queued" } } as const;
const emptySummary = { created: 0, existing: 0, rejected: 0 };

function setup() {
  vi.spyOn(console, "info").mockImplementation(() => {});
  const ingest = vi.fn<IngestionService["ingest"]>().mockResolvedValue(created);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  return { initializer: new SeedInitializer({ ingest }), ingest, log };
}

async function mailboxFile(content: string) {
  const path = join(tmpdir(), `seed-${randomUUID()}.json`);
  await writeFile(path, content, { encoding: "utf8", flag: "wx" });
  onTestFinished(() => unlink(path));
  return path;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("SeedInitializer", () => {
  it("submits rows in order and continues after both invalid rows and unexpected failures", async () => {
    const { initializer, ingest, log } = setup();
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
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("emails[1]"), { id: undefined, error: invalid });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("emails[3]"), { id: "c", error: failure });
  });

  it("ingests the configured fixture into the repository and preserves the queue on reimport", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const repository = new EmailRepository();
    const initializer = new SeedInitializer(new IngestionService(repository));
    vi.stubEnv("SEED_MAILBOX_PATH", "data/mock_mailbox_data.json");
    expect(await initializer.initialize()).toEqual({ created: 10, existing: 0, rejected: 0 });
    expect(await initializer.initialize()).toEqual({ created: 0, existing: 10, rejected: 0 });
    const page = await repository.listEmails(0, 10);
    expect(page.total).toBe(10);
    for (const email of page.items.reverse()) {
      const claimed = await repository.claimNextQueued();
      expect(claimed?.id).toBe(email.id);
      expect(log).toHaveBeenCalledWith(expect.stringContaining("created"), {
        seedId: claimed?.seedId, recordId: email.id, status: "queued",
      });
    }
    expect(await repository.claimNextQueued()).toBeNull();
  });

  it("reports missing configuration and unreadable files", async () => {
    const { initializer, ingest, log } = setup();
    vi.stubEnv("SEED_MAILBOX_PATH", undefined);
    expect(await initializer.initialize()).toEqual(emptySummary);
    expect(await initializer.initialize("   ")).toEqual(emptySummary);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("SEED_MAILBOX_PATH"));
    const missing = join(tmpdir(), `absent-${randomUUID()}.json`);
    expect(await initializer.initialize(missing)).toEqual(emptySummary);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(missing), expect.objectContaining({ code: "ENOENT" }));
    expect(ingest).not.toHaveBeenCalled();
  });

  it.each([
    ["", "parse JSON"], ["{bad", "parse JSON"], ["null", "emails array"],
    ["{}", "emails array"], ['{"emails":{}}', "emails array"],
  ])("reports invalid file content %j", async (content, diagnostic) => {
    const { initializer, ingest, log } = setup();
    expect(await initializer.initialize(await mailboxFile(content))).toEqual(emptySummary);
    expect(log.mock.calls[0][0]).toContain(diagnostic);
    expect(ingest).not.toHaveBeenCalled();
  });

  it("accepts a UTF-8 mailbox with a BOM and an empty emails array", async () => {
    const { initializer, ingest, log } = setup();
    expect(await initializer.initialize(await mailboxFile('\uFEFF{"emails":[]}'))).toEqual(emptySummary);
    expect(log).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
  });
});
