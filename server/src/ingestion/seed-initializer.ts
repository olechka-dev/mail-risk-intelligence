import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { IngestionService } from "./ingestion-service.js";

export interface SeedImportSummary {
  created: number;
  existing: number;
  rejected: number;
}

export class SeedInitializer {
  constructor(private readonly ingestion: Pick<IngestionService, "ingest">) {}

  async initialize(filePath = process.env.SEED_MAILBOX_PATH): Promise<SeedImportSummary> {
    const summary = { created: 0, existing: 0, rejected: 0 };
    if (!filePath?.trim()) {
      console.error("Seed import skipped: SEED_MAILBOX_PATH is missing or blank.");
      return summary;
    }

    const path = resolve(filePath);
    let content: string;
    try {
      content = await readFile(path, "utf8");
    } catch (error) {
      console.error(`Seed import could not read ${path}.`, error);
      return summary;
    }

    let mailbox: unknown;
    try {
      mailbox = JSON.parse(content.replace(/^\uFEFF/, ""));
    } catch (error) {
      console.error(`Seed import could not parse JSON in ${path}.`, error);
      return summary;
    }
    if (!mailbox || typeof mailbox !== "object" || !("emails" in mailbox) || !Array.isArray(mailbox.emails)) {
      console.error(`Seed import expected a top-level emails array in ${path}.`);
      return summary;
    }

    const rows: unknown[] = mailbox.emails;
    for (const [index, row] of rows.entries()) {
      const seedId = row && typeof row === "object" && "id" in row && typeof row.id === "string" ? row.id : undefined;
      try {
        const result = await this.ingestion.ingest({ kind: "seed", row });
        summary[result.outcome]++;
        console.info(`Seed emails[${index}] ${result.outcome}`, {
          seedId, recordId: result.id, status: result.processing.status,
        });
      } catch (error) {
        summary.rejected++;
        console.error(`Seed import failed for emails[${index}] in ${path}.`, { id: seedId, error });
      }
    }
    return summary;
  }
}
