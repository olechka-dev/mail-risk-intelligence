import type { EmailRecord, ProcessingState } from "@mail-risk-intelligence/shared";

export interface IngestionResult {
  outcome: "created" | "existing";
  id: string;
  processing: ProcessingState;
}

export interface IngestionWriter {
  /** Atomically return the existing record's ID and state on a seedId match. Otherwise insert. */
  insertOrReturnExisting(record: EmailRecord): IngestionResult;
}
