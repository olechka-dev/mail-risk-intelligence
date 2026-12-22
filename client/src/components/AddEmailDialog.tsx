import { useEffect, useRef, useState, type FormEvent } from "react";
import { addEmail } from "../api/emails";

export function AddEmailDialog({ onClose, onAccepted }: { onClose: () => void; onAccepted: (id: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<"paste" | "upload">("paste");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { dialog.current?.showModal(); }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const input = mode === "paste" ? text : file;
    if (input === null || (typeof input === "string" && !input.trim())) return;
    if (input instanceof File && !/\.(txt|pdf|eml)$/i.test(input.name)) {
      setError("Choose a TXT, PDF, or EML file.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const { id } = await addEmail(input);
      dialog.current?.close();
      onAccepted(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to add email.");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="add-dialog" onClose={onClose} aria-labelledby="add-email-title">
    <div className="flex items-center justify-between gap-3">
      <h2 id="add-email-title">Add Email</h2>
      <button type="button" className="close" aria-label="Close dialog" onClick={() => dialog.current?.close()}>
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M4 4l8 8M12 4l-8 8" />
        </svg>
      </button>
    </div>
    <form onSubmit={submit} className="mt-5 grid gap-4">
      <fieldset disabled={busy} className="grid min-w-0 gap-4">
        <legend className="sr-only">Input method</legend>
        <div className="mode-switch">
          {(["paste", "upload"] as const).map(value => <label key={value}>
            <input type="radio" name="method" checked={mode === value} value={value}
              onChange={() => { setMode(value); setError(""); }} />
            {value === "paste" ? "Paste text" : "Upload file"}
          </label>)}
        </div>
        <label hidden={mode !== "paste"}>Email text
          <textarea value={text} onChange={e => { setText(e.target.value); setError(""); }} rows={8} />
        </label>
        <label hidden={mode !== "upload"}>Email file
          <input type="file" accept=".txt,.pdf,.eml" aria-describedby="upload-formats"
            onChange={e => { setFile(e.target.files?.[0] ?? null); setError(""); }} />
          <span id="upload-formats" className="text-sm font-normal text-muted">TXT, PDF, or EML · 1 MiB request limit</span>
        </label>
      </fieldset>
      {error && <p role="alert" className="error">{error}</p>}
      <button className="primary justify-self-end" disabled={busy || (mode === "paste" ? !text.trim() : !file)}>
        {busy ? "Submitting…" : "Add Email"}
      </button>
    </form>
  </dialog>;
}
