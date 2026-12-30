import {
  emailRecordSchema, type EmailPage, type EmailRecord, type EmailSummary, type Extraction, type RiskAnalysis,
} from "@mail-risk-intelligence/shared";
import type { EmailRepository, IngestionResult } from "../contracts/email-repository.js";
import {
  completeAssessment, completeExtraction, failProcessing, startExtraction, type ProcessingStage,
} from "../domain/email-processing.js";
import { toCompletedAnalysis, toEmailSummary } from "../domain/email-projections.js";

export class InMemoryEmailRepository implements EmailRepository {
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

    const record = this.update(next.value, startExtraction);
    this.queuedIds.delete(record.id);
    return structuredClone(record);
  }

  async getById(id: string): Promise<EmailRecord | null> {
    const record = this.records.get(id);
    return record ? structuredClone(record) : null;
  }

  *completedAnalyses() {
    for (const record of this.records.values()) {
      const analysis = toCompletedAnalysis(record);
      if (analysis) yield structuredClone(analysis);
    }
  }

  private update(id: string, transition: (record: EmailRecord) => EmailRecord): EmailRecord {
    const current = this.records.get(id);
    if (!current) throw new Error(`Email not found: ${id}`);
    const updated = transition(current);
    this.records.set(id, updated);
    return updated;
  }

  saveExtraction(id: string, extraction: Extraction): void {
    this.update(id, record => completeExtraction(record, extraction));
  }

  saveAnalysis(id: string, analysis: RiskAnalysis): void {
    this.update(id, record => completeAssessment(record, analysis));
  }

  failStage(id: string, stage: ProcessingStage, reason: string): void {
    this.update(id, record => failProcessing(record, stage, reason));
  }

  async listEmails(fromIndex: number, count: number): Promise<EmailPage> {
    if (!Number.isInteger(fromIndex) || fromIndex < 0 || !Number.isInteger(count) || count < 0) {
      throw new RangeError("fromIndex and count must be nonnegative integers.");
    }
    const total = this.ingestionOrder.length;
    const items: EmailSummary[] = [];
    for (let i = total - 1 - fromIndex; i >= 0 && items.length < count; i--) {
      items.push(toEmailSummary(this.records.get(this.ingestionOrder[i])!));
    }
    return { items, total };
  }
}
