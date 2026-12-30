import { AttachmentIssue, type EmailRecord } from "@mail-risk-intelligence/shared";
import { EmailDate } from "./EmailDate";
import { RiskBadge } from "./RiskBadge";

const attachmentMessages: Record<AttachmentIssue, string> = {
  [AttachmentIssue.Unsupported]: "Unsupported attachment format.",
  [AttachmentIssue.Unreadable]: "Could not read text from this attachment.",
  [AttachmentIssue.Unavailable]: "No attachment text was supplied.",
};

export function EmailDetail({ record }: { record: EmailRecord }) {
  const { headers, extraction, analysis, processing } = record;
  const recipients = headers?.recipients ?? extraction?.recipients;
  const entities = new Map(analysis?.entities.map(entity => [entity.id, entity.label]));
  return <>
    <header className="detail-heading">
      <h2>{headers?.subject ?? extraction?.subject ?? "Untitled email"}</h2>
      <RiskBadge riskLevel={analysis?.level ?? null} processingStatus={processing.status} />
      <div className="text-sm text-muted">
        <p><EmailDate sentAt={headers?.sentAt ?? extraction?.sentAt} receivedAt={record.receivedAt} />
          {" · "}{headers?.sender ?? extraction?.sender ?? "Unknown sender"}</p>
        {recipients?.length ? <p className="mt-1">To: {recipients.join(", ")}</p> : null}
      </div>
    </header>
    <section>
      <h3>Risk assessment</h3>
      {analysis ? <>
        <p>{analysis.rationale}</p>
        {analysis.tags.length > 0 && <ul className="chips">{analysis.tags.map((tag, i) =>
          <li key={i}>{tag}</li>)}</ul>}
      </> : processing.status === "failed" ?
        <p role="status">{processing.stage === "extracting" ? "Extraction" : "Assessment"} failed. {processing.reason}</p> :
        <p className="text-muted">Assessment pending.</p>}
    </section>
    <section>
      <h3>Original email</h3>
      {record.originalText && <p className="whitespace-pre-wrap">{record.originalText}</p>}
      {record.attachments.map((file, i) => <div key={i} className="attachment">
        <h4>{file.filename}</h4>
        <p className="whitespace-pre-wrap">{file.status === "extracted" ? file.extractedText : attachmentMessages[file.status]}</p>
      </div>)}
    </section>
    {extraction && <section>
      <h3>Extracted facts</h3>
      <p>{extraction.summary}</p>
      <dl className="mt-3">{extraction.facts.map((fact, i) => <div key={i} className="fact">
        <dt className="capitalize text-muted">{fact.kind}</dt>
        <dd className="text-right font-semibold">{fact.value}</dd>
        <dd className="col-span-2 text-sm text-muted">
          {fact.source.kind === "attachment" ? fact.source.filename : "Email body"} · “{fact.source.text}”
        </dd>
      </div>)}</dl>
    </section>}
    {analysis && <section>
      <h3>Entities &amp; relationships</h3>
      {analysis.entities.length > 0 ? <ul className="chips">{analysis.entities.map(entity =>
        <li key={entity.id}>{entity.label} <span className="text-muted">· {entity.kind}</span></li>)}</ul> :
        <p className="text-muted">No entities identified.</p>}
      {analysis.relationships.length > 0 && <ul className="mt-3 grid gap-2">{analysis.relationships.map((edge, i) =>
        <li key={i}>{entities.get(edge.fromId)} → {edge.predicate.replaceAll("_", " ")} → {entities.get(edge.toId)}</li>)}</ul>}
    </section>}
  </>;
}
