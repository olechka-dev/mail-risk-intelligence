import {
  emailRecordSchema, type EmailRecord, type Extraction, type ProcessingState, type RiskAnalysis,
} from "@mail-risk-intelligence/shared";

export type ProcessingStage = Extract<ProcessingState, { status: "failed" }>["stage"];

function transition(
  record: EmailRecord,
  expected: "queued" | ProcessingStage,
  changes: Pick<EmailRecord, "processing" | "extraction" | "analysis">,
): EmailRecord {
  if (record.processing.status !== expected) {
    throw new Error(`Cannot update email ${record.id}: expected stage ${expected}.`);
  }
  return emailRecordSchema.parse({ ...record, ...changes });
}

export function startExtraction(record: EmailRecord): EmailRecord {
  return transition(record, "queued", { processing: { status: "extracting" } });
}

export function completeExtraction(record: EmailRecord, extraction: Extraction): EmailRecord {
  return transition(record, "extracting", { extraction, processing: { status: "assessing" } });
}

export function completeAssessment(record: EmailRecord, analysis: RiskAnalysis): EmailRecord {
  return transition(record, "assessing", { analysis, processing: { status: "complete" } });
}

export function failProcessing(record: EmailRecord, stage: ProcessingStage, reason: string): EmailRecord {
  return transition(record, stage, { processing: { status: "failed", stage, reason } });
}
