import {
  emailRecordSchema, type EmailPage, type EmailRecord, type EmailSummary, type Extraction, type RiskAnalysis,
} from "@mail-risk-intelligence/shared";
import type { IngestionResult, IngestionWriter } from "../contracts/ingestion-writer.js";
import type { ProcessingStage } from "../contracts/pipeline-agents.js";

function summarize(record: EmailRecord): EmailSummary {
  const { headers, extraction } = record;
  return {
    id: record.id,
    sender: headers?.sender ?? extraction?.sender ?? null,
    subject: headers?.subject ?? extraction?.subject ?? null,
    sentAt: headers?.sentAt ?? extraction?.sentAt ?? null,
    receivedAt: record.receivedAt,
    processingStatus: record.processing.status,
    riskLevel: record.analysis?.level ?? null,
  };
}

export class EmailRepository implements IngestionWriter {
  private readonly records = new Map<string, EmailRecord>();
  private readonly idBySeedId = new Map<string, string>();
  private readonly ingestionOrder: string[] = [];
  private readonly queuedIds = new Set<string>();

  insertOrReturnExisting(input: EmailRecord): IngestionResult {
    const record = emailRecordSchema.parse(input);
    const storedId = record.seedId === undefined ? undefined : this.idBySeedId.get(record.seedId);
    if (this.records.has(record.id) && record.id !== storedId) {
      throw new Error(`Email ID already exists: ${record.id}`);
    }
    if (storedId !== undefined) {
      const existing = this.records.get(storedId)!;
      return { outcome: "existing", id: existing.id, processing: structuredClone(existing.processing) };
    }

    this.records.set(record.id, record);
    if (record.seedId !== undefined) this.idBySeedId.set(record.seedId, record.id);
    this.ingestionOrder.push(record.id);
    if (record.processing.status === "queued") this.queuedIds.add(record.id);
    return { outcome: "created", id: record.id, processing: structuredClone(record.processing) };
  }

  async claimNextQueued(): Promise<EmailRecord | null> {
    const next = this.queuedIds.values().next();
    if (next.done) return null;

    const record = this.records.get(next.value)!;
    record.processing = { status: "extracting" };
    this.queuedIds.delete(record.id);
    return structuredClone(record);
  }

  async getById(id: string): Promise<EmailRecord | null> {
    const record = this.records.get(id);
    return record ? structuredClone(record) : null;
  }

  *completedAnalyses() {
    for (const record of this.records.values()) {
      if (record.processing.status === "complete" && record.analysis) {
        yield {
          id: record.id, subject: record.headers?.subject ?? record.extraction?.subject ?? null,
          entities: structuredClone(record.analysis.entities),
          relationships: structuredClone(record.analysis.relationships),
        };
      }
    }
  }

  private updateStage(id: string, expected: ProcessingStage, changes: Pick<EmailRecord, "processing"> &
    Partial<Pick<EmailRecord, "extraction" | "analysis">>): void {
    const current = this.records.get(id);
    if (current?.processing.status !== expected) {
      throw new Error(`Cannot update email ${id}: expected stage ${expected}.`);
    }
    // Validate the combined record (including evidence and stage consistency) before replacing it.
    const updated = emailRecordSchema.parse({ ...current, ...changes });
    this.records.set(id, updated);
  }

  saveExtraction(id: string, extraction: Extraction): void {
    this.updateStage(id, "extracting", { extraction, processing: { status: "assessing" } });
  }

  saveAnalysis(id: string, analysis: RiskAnalysis): void {
    this.updateStage(id, "assessing", { analysis, processing: { status: "complete" } });
  }

  failStage(id: string, stage: ProcessingStage, reason: string): void {
    this.updateStage(id, stage, { processing: { status: "failed", stage, reason } });
  }

  async listEmails(fromIndex: number, count: number): Promise<EmailPage> {
    if (!Number.isInteger(fromIndex) || fromIndex < 0 || !Number.isInteger(count) || count < 0) {
      throw new RangeError("fromIndex and count must be nonnegative integers.");
    }
    const total = this.ingestionOrder.length;
    const items: EmailSummary[] = [];
    for (let i = total - 1 - fromIndex; i >= 0 && items.length < count; i--) {
      items.push(summarize(this.records.get(this.ingestionOrder[i])!));
    }
    return { items, total };
  }
}
