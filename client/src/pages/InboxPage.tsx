import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { EmailPage, EmailRecord, ProcessingState } from "@mail-risk-intelligence/shared";
import { getEmail, listEmails } from "../api/emails";
import { AddEmailDialog } from "../components/AddEmailDialog";
import { EmailDetail } from "../components/EmailDetail";
import { InboxList } from "../components/InboxList";

const KnowledgeGraphDialog = lazy(() => import("../components/KnowledgeGraphDialog"));

const pageSize = 10;
const refreshTimeout = 10_000;
function pending(status: ProcessingState["status"] | undefined) {
  return status === "queued" || status === "extracting" || status === "assessing";
}
const desktopViewport = window.matchMedia("(width > 768px)");
function subscribeViewport(update: () => void) {
  desktopViewport.addEventListener("change", update);
  return () => desktopViewport.removeEventListener("change", update);
}

export function InboxPage() {
  const desktop = useSyncExternalStore(subscribeViewport, () => desktopViewport.matches);
  const [request, setRequest] = useState<{ index: number; select?: string }>({ index: 0 });
  const [page, setPage] = useState<EmailPage | null>(null);
  const [pageError, setPageError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ id: string; record?: EmailRecord; error?: string } | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const [graphOpen, setGraphOpen] = useState(false);
  const graphButton = useRef<HTMLButtonElement>(null);

  function changePage(index: number, select?: string) {
    setPage(null);
    setPageError("");
    setRefreshError("");
    setSelected(null);
    setDetail(null);
    setRequest({ index, select });
  }
  useEffect(() => {
    const controller = new AbortController();
    listEmails(request.index * pageSize, pageSize, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setPage(result);
      setSelected(request.select ?? (desktopViewport.matches ? result.items[0]?.id ?? null : null));
    }).catch(err => {
      if (!controller.signal.aborted) setPageError(err instanceof Error ? err.message : "Unable to load inbox.");
    });
    return () => controller.abort();
  }, [request]);

  useEffect(() => {
    if (desktop && !selected && page?.items.length) setSelected(page.items[0].id);
  }, [desktop, page, selected]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    getEmail(selected, controller.signal).then(record => {
      if (!controller.signal.aborted) setDetail({ id: selected, record });
    }).catch(err => {
      if (!controller.signal.aborted) setDetail({ id: selected, error: err instanceof Error ? err.message : "Unable to load email." });
    });
    return () => controller.abort();
  }, [selected]);

  const current = detail?.id === selected ? detail : null;
  const selectedStatus = current?.record?.processing.status;
  const needsRefresh = page?.items.some(email => pending(email.processingStatus)) || pending(selectedStatus);
  useEffect(() => {
    if (!needsRefresh) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function refresh() {
      try {
        const updated = await listEmails(request.index * pageSize, pageSize, signal);
        const summary = updated.items.find(email => email.id === selected);
        // A concurrent insert can move the selected record off this page.
        if (selected && (summary ? summary.processingStatus !== selectedStatus : pending(selectedStatus))) {
          const record = await getEmail(selected, signal);
          if (signal.aborted) return;
          setDetail({ id: selected, record });
        }
        if (signal.aborted) return;
        setPage(updated);
        setRefreshError("");
      } catch {
        if (!signal.aborted) setRefreshError("Could not refresh the inbox. Retrying…");
      } finally {
        if (!signal.aborted) timer = window.setTimeout(refresh, refreshTimeout);
      }
    }
    timer = window.setTimeout(refresh, refreshTimeout);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [request, needsRefresh, selected, selectedStatus]);

  const panel = selected && <article id="email-detail" className="detail panel" aria-label="Email detail">
    {current?.record ? <EmailDetail record={current.record} /> : current?.error ?
      <p className="error" role="alert">{current.error}</p> : <p role="status" className="text-muted">Loading email…</p>}
  </article>;

  return <div className="shell">
    <header className="topbar">
      <h1><svg width="23" height="25" viewBox="0 0 24 26" fill="none" aria-hidden="true">
        <path d="M12 2 21 6v7c0 5-3.7 9-9 11-5.3-2-9-6-9-11V6z" stroke="currentColor" strokeWidth="1.8" />
        <path d="m8.5 12.4 2.4 2.4 4.8-5.1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>Mail Risk Intelligence</h1>
      <div className="flex flex-wrap gap-2">
        <button ref={graphButton} className="secondary" onClick={() => setGraphOpen(true)}>Show Knowledge Graph</button>
        <button ref={addButton} className="primary" onClick={() => setDialogOpen(true)}><span aria-hidden="true">+</span> Add Email</button>
      </div>
    </header>
    <main className="mailbox">
      <section aria-labelledby="inbox-heading" className="min-w-0">
        <h2 id="inbox-heading" className="inbox-heading">Inbox {page && <span>{page.total}</span>}</h2>
        {needsRefresh && refreshError && <p role="status" className="notice">{refreshError}</p>}
        {pageError ? <p role="alert" className="error">{pageError} <button className="underline" onClick={() => changePage(request.index)}>Try again</button></p> :
          page ? <InboxList page={page} index={request.index} pageSize={pageSize} selected={selected} mobile={!desktop}
            detail={panel} onSelect={id => setSelected(!desktop && id === selected ? null : id)} onPage={changePage} /> :
            <p role="status" className="notice">Loading inbox…</p>}
      </section>
      {desktop && panel}
    </main>
    {graphOpen && <Suspense fallback={<p role="status">Opening graph…</p>}>
      <KnowledgeGraphDialog onClose={() => { setGraphOpen(false); graphButton.current?.focus(); }} />
    </Suspense>}
    {dialogOpen && <AddEmailDialog onClose={() => { setDialogOpen(false); addButton.current?.focus(); }}
      onAccepted={id => changePage(0, id)} />}
  </div>;
}
