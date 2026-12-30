import type { EmailPage, EmailRecord, Extraction, ProcessingState, RiskAnalysis } from "@mail-risk-intelligence/shared";
import type { ProcessingStage } from "../domain/email-processing.js";
import type { CompletedAnalysis } from "../domain/email-projections.js";

export interface IngestionResult {
  outcome: "created" | "existing";
  id: string;
  processing: ProcessingState;
}

export interface IngestionWriter {
  /** Atomically return the existing record's ID and state on a seedId match. Otherwise insert. */
  insertOrReturnExisting(record: EmailRecord): IngestionResult;
}

export interface EmailReader {
  getById(id: string): Promise<EmailRecord | null>;
  listEmails(fromIndex: number, count: number): Promise<EmailPage>;
}

export interface PipelineRepository {
  /** Atomically claim the oldest queued email and mark it as extracting. */
  claimNextQueued(): Promise<EmailRecord | null>;
  saveExtraction(id: string, extraction: Extraction): void;
  saveAnalysis(id: string, analysis: RiskAnalysis): void;
  failStage(id: string, stage: ProcessingStage, reason: string): void;
}

export interface AnalysisReader {
  completedAnalyses(): Iterable<CompletedAnalysis>;
}

export interface EmailRepository extends IngestionWriter, EmailReader, PipelineRepository, AnalysisReader {}
