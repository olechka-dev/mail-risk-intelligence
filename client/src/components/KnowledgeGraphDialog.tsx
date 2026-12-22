import { useEffect, useRef, useState } from "react";
import type { EmailRecord, GraphNode, KnowledgeGraph } from "@mail-risk-intelligence/shared";
import { getEmail } from "../api/emails";
import { getGraph } from "../api/graph";
import { EmailDetail } from "./EmailDetail";
import { GraphCanvas } from "./GraphCanvas";

function SourceEmailDetail({ id }: { id: string }) {
  const [email, setEmail] = useState<EmailRecord>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    getEmail(id, signal).then(record => {
      if (!signal.aborted) setEmail(record);
    }).catch(err => {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Could not load email.");
    });
    return () => controller.abort();
  }, [id]);
  if (error) return <p role="alert" className="error">{error}</p>;
  return email ? <article className="detail panel"><EmailDetail record={email} /></article>
    : <p role="status" className="notice">Loading email…</p>;
}

function NodeDetails({ graph, node, onOpenEmail }: {
  graph: KnowledgeGraph; node: GraphNode; onOpenEmail: (id: string) => void;
}) {
  const labels = new Map(graph.nodes.map(n => [n.id, n.label]));
  const subjects = new Map(graph.sourceEmails.map(email => [email.id, email.subject]));
  const edges = graph.edges.filter(edge => edge.fromId === node.id || edge.toId === node.id);
  function emailLinks(ids: string[]) {
    return <ul className="graph-sources">{ids.map(id => <li key={id}>
      <button onClick={() => onOpenEmail(id)}>{subjects.get(id) || id}</button>
    </li>)}</ul>;
  }
  return <>
    <p className="text-sm capitalize text-muted">{node.kind}</p>
    <h3>{node.label}</h3>
    <h4>Source emails</h4>{emailLinks(node.sourceEmailIds)}
    <h4>Connections</h4>
    {edges.length ? <ul className="graph-connections">{edges.map(edge => <li key={edge.id}>
      <span>{labels.get(edge.fromId)} → {edge.predicate.replaceAll("_", " ")} → {labels.get(edge.toId)}</span>
      {emailLinks(edge.sourceEmailIds)}
    </li>)}</ul> : <p className="notice">No connections.</p>}
  </>;
}

export default function KnowledgeGraphDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [graph, setGraph] = useState<KnowledgeGraph>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [emailId, setEmailId] = useState<string | null>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    const controller = new AbortController();
    getGraph(controller.signal).then(result => {
      if (!controller.signal.aborted) setGraph(result);
    }).catch(err => {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Could not load graph.");
    });
    return () => controller.abort();
  }, [attempt]);
  const selected = graph?.nodes.find(node => node.id === selectedId);
  return <dialog ref={dialog} className="add-dialog graph-dialog" aria-labelledby="graph-title" onClose={onClose}>
    <header className="mb-4 flex items-center justify-between gap-3">
      <h2 id="graph-title">Knowledge Graph</h2>
      <button type="button" className="close" aria-label="Close dialog" onClick={() => dialog.current?.close()}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </header>
    {emailId ? <>
      <button className="secondary mb-3" onClick={() => setEmailId(null)}>← Back to graph</button>
      <SourceEmailDetail key={emailId} id={emailId} />
    </> : error ? <p className="error" role="alert">{error} <button className="underline" onClick={() => {
      setError(""); setAttempt(value => value + 1);
    }}>Try again</button></p> : !graph ? <p role="status" className="notice">Loading graph…</p>
    : !graph.nodes.length ? <p className="notice">No entities from completed email analyses yet.</p>
    : <div className="graph-layout">
      <GraphCanvas graph={graph} initialSelection={selectedId} onSelect={setSelectedId} />
      <aside className="graph-inspector" aria-label="Entity details">
        {selected ? <NodeDetails graph={graph} node={selected} onOpenEmail={setEmailId} />
          : <p className="notice">Select an entity to see its connections and source emails.</p>}
      </aside>
    </div>}
  </dialog>;
}
