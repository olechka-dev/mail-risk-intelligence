import type { EmailSummary } from "@mail-risk-intelligence/shared";

const risks = {
  none: { label: "No risk", colors: "bg-green-50 text-green-800" },
  low: { label: "Low risk", colors: "bg-blue-50 text-blue-800" },
  medium: { label: "Medium risk", colors: "bg-amber-100 text-amber-900" },
  high: { label: "High risk", colors: "bg-red-100 text-red-800" },
};
const statusLabels = {
  queued: "Queued", extracting: "Extracting", assessing: "Assessing",
  failed: "Processing failed", complete: "Complete",
};

export function RiskBadge({ riskLevel, processingStatus }: Pick<EmailSummary, "riskLevel" | "processingStatus">) {
  const { label, colors } = riskLevel === null ?
    { label: statusLabels[processingStatus], colors: "bg-slate-100 text-slate-700" } : risks[riskLevel];
  return <span className={`badge ${colors}`}>{label}</span>;
}
