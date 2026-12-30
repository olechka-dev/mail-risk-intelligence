import type { EmailRecord, EmailSummary, RiskAnalysis } from "@mail-risk-intelligence/shared";

export type CompletedAnalysis = Pick<EmailSummary, "id" | "subject"> & Pick<RiskAnalysis, "entities" | "relationships">;

function subjectOf(record: EmailRecord) {
  return record.headers?.subject ?? record.extraction?.subject ?? null;
}

export function toEmailSummary(record: EmailRecord): EmailSummary {
  const { headers, extraction } = record;
  return {
    id: record.id,
    sender: headers?.sender ?? extraction?.sender ?? null,
    subject: subjectOf(record),
    sentAt: headers?.sentAt ?? extraction?.sentAt ?? null,
    receivedAt: record.receivedAt,
    processingStatus: record.processing.status,
    riskLevel: record.analysis?.level ?? null,
  };
}

export function toCompletedAnalysis(record: EmailRecord): CompletedAnalysis | undefined {
  if (record.processing.status !== "complete" || !record.analysis) return;
  const { entities, relationships } = record.analysis;
  return { id: record.id, subject: subjectOf(record), entities, relationships };
}
