import type { EmailRecord, Extraction, RiskAnalysis } from "@mail-risk-intelligence/shared";
import { describe, expect, it } from "vitest";
import { completeAssessment, completeExtraction, failProcessing, startExtraction } from "../src/domain/email-processing.js";
import { toCompletedAnalysis, toEmailSummary } from "../src/domain/email-projections.js";

const queued: EmailRecord = {
  id: "mail", source: "paste", receivedAt: "2026-06-01T00:00:00Z", processing: { status: "queued" },
  headers: { subject: "Original subject" }, originalText: "Invoice for $10.", attachments: [],
};
const extraction: Extraction = {
  sender: "Sam", recipients: null, sentAt: null, subject: "Inferred subject", summary: "Invoice",
  facts: [{ kind: "amount", value: "$10", source: { kind: "body", text: "Invoice for $10" } }],
};
const analysis: RiskAnalysis = {
  level: "low", rationale: "Routine invoice.", tags: [], relationships: [],
  entities: [{ id: "amount", kind: "amount", label: "$10" }],
};

describe("email processing", () => {
  it("advances through the stages without changing previous records", () => {
    const extracting = startExtraction(queued);
    const assessing = completeExtraction(extracting, extraction);
    const complete = completeAssessment(assessing, analysis);

    expect(queued.processing.status).toBe("queued");
    expect(extracting).toEqual({ ...queued, processing: { status: "extracting" } });
    expect(assessing).toEqual({ ...queued, processing: { status: "assessing" }, extraction });
    expect(complete).toEqual({ ...queued, processing: { status: "complete" }, extraction, analysis });
  });

  it("preserves only the results available at the failed stage", () => {
    const extracting = startExtraction(queued);
    const assessing = completeExtraction(extracting, extraction);
    expect(failProcessing(extracting, "extracting", "Timeout")).toEqual({
      ...queued, processing: { status: "failed", stage: "extracting", reason: "Timeout" },
    });
    expect(failProcessing(assessing, "assessing", "Timeout")).toEqual({
      ...queued, extraction, processing: { status: "failed", stage: "assessing", reason: "Timeout" },
    });
  });

  it("rejects duplicate claims, skipped stages, stale writes and attempts to reopen terminal records", () => {
    const extracting = startExtraction(queued);
    const assessing = completeExtraction(extracting, extraction);
    const complete = completeAssessment(assessing, analysis);
    const failed = failProcessing(extracting, "extracting", "Timeout");
    expect(() => startExtraction(extracting)).toThrow("expected stage queued");
    expect(() => completeAssessment(extracting, analysis)).toThrow("expected stage assessing");
    expect(() => failProcessing(assessing, "extracting", "Late")).toThrow("expected stage extracting");
    expect(() => completeExtraction(failed, extraction)).toThrow("expected stage extracting");
    expect(() => startExtraction(complete)).toThrow("expected stage queued");
  });

  it("rejects ungrounded evidence and broken relationship references", () => {
    const extracting = startExtraction(queued);
    expect(() => completeExtraction(extracting, { ...extraction, facts: [
      { ...extraction.facts[0], value: "$99" },
    ] })).toThrow();
    const assessing = completeExtraction(extracting, extraction);
    expect(() => completeAssessment(assessing, { ...analysis, relationships: [
      { fromId: "unknown", predicate: "pays", toId: "amount" },
    ] })).toThrow();
  });
});

it("uses the same subject for the inbox and graph and excludes unfinished analyses", () => {
  const assessing = completeExtraction(startExtraction(queued), extraction);
  expect(toCompletedAnalysis(assessing)).toBeUndefined();
  expect(toEmailSummary(assessing)).toMatchObject({ sender: "Sam", subject: "Original subject", riskLevel: null });
  const complete = completeAssessment(assessing, analysis);
  expect(toCompletedAnalysis(complete)).toEqual({
    id: queued.id, subject: "Original subject", entities: analysis.entities, relationships: [],
  });
  const withoutHeaders = { ...complete, headers: undefined };
  expect(toEmailSummary(withoutHeaders)).toMatchObject({ subject: "Inferred subject", riskLevel: "low" });
  expect(toCompletedAnalysis(withoutHeaders)?.subject).toBe("Inferred subject");
});
