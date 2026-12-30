import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ApplicationError } from "../application-error.js";
import { elapsedMs, type Logger } from "../logger.js";
import type { IngestionService } from "./ingestion-service.js";

export interface SeedImportSummary {
  created: number;
  existing: number;
  rejected: number;
}

export class SeedInitializer {
  constructor(private readonly ingestion: Pick<IngestionService, "ingest">, private readonly log: Logger) {}

  async initialize(filePath?: string): Promise<SeedImportSummary> {
    const summary = { created: 0, existing: 0, rejected: 0 };
    if (!filePath?.trim()) {
      this.log.warn({ event: "seed.skipped", stage: "seed.configure", category: "configuration" },
        "Seed import skipped because SEED_MAILBOX_PATH is missing or blank.");
      return summary;
    }

    const path = resolve(filePath);
    let content: string;
    try {
      content = await readFile(path, "utf8");
    } catch (error) {
      this.log.error({ event: "seed.failed", stage: "seed.read", category: "file_error", error },
        "Could not read the configured seed mailbox.");
      return summary;
    }

    let mailbox: unknown;
    try {
      mailbox = JSON.parse(content.replace(/^\uFEFF/, ""));
    } catch (error) {
      this.log.error({ event: "seed.failed", stage: "seed.parse", category: "invalid_input", error },
        "Could not parse JSON in the seed mailbox.");
      return summary;
    }
    if (!mailbox || typeof mailbox !== "object" || !("emails" in mailbox) || !Array.isArray(mailbox.emails)) {
      this.log.error({ event: "seed.failed", stage: "seed.validate", category: "invalid_input" },
        "Seed import expected a top-level emails array.");
      return summary;
    }

    const rows: unknown[] = mailbox.emails;
    for (const [index, row] of rows.entries()) {
      const start = performance.now();
      try {
        const result = await this.ingestion.ingest({ kind: "seed", row });
        summary[result.outcome]++;
        this.log.info({
          event: "seed.ingested", stage: "seed.ingest", index, emailId: result.id, outcome: result.outcome, durationMs: elapsedMs(start),
        }, `Seed email ${index} ${result.outcome}.`);
      } catch (error) {
        summary.rejected++;
        this.log.error({
          event: "seed.failed", stage: "seed.ingest", index, durationMs: elapsedMs(start), error,
          category: error instanceof ApplicationError ? error.code : "ingestion_error",
        }, `Could not ingest seed email at index ${index}.`);
      }
    }
    return summary;
  }
}
