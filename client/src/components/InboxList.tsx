import type { ReactNode } from "react";
import type { EmailPage } from "@mail-risk-intelligence/shared";
import { EmailDate } from "./EmailDate";
import { RiskBadge } from "./RiskBadge";

interface Props {
  page: EmailPage;
  index: number;
  pageSize: number;
  selected: string | null;
  mobile: boolean;
  detail: ReactNode;
  onSelect: (id: string) => void;
  onPage: (index: number) => void;
}

export function InboxList({ page, index, pageSize, selected, mobile, detail, onSelect, onPage }: Props) {
  const pages = Math.ceil(page.total / pageSize);
  if (page.total === 0) return <p className="notice">Your inbox is empty.</p>;
  return <>
    <ul className="grid gap-2">
      {page.items.map(email => {
        const active = email.id === selected;
        return <li key={email.id} className="min-w-0">
          <button type="button" className="mail-row" data-active={active}
            aria-expanded={mobile ? active : undefined} aria-current={active ? "true" : undefined}
            aria-controls={active ? "email-detail" : undefined} onClick={() => onSelect(email.id)}>
            <span className="block truncate text-sm text-muted">{email.sender ?? "Unknown sender"}</span>
            <span className="my-1 block font-semibold leading-snug">{email.subject ?? "Untitled email"}</span>
            <span className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <RiskBadge {...email} />
              <span className="text-xs text-muted"><EmailDate {...email} /></span>
            </span>
          </button>
          {mobile && active && detail}
        </li>;
      })}
    </ul>
    {pages > 1 && <nav aria-label="Inbox pagination" className="pagination">
      <button className="secondary" disabled={index === 0} onClick={() => onPage(index - 1)}>Previous</button>
      <span>Page {index + 1} of {pages}</span>
      <button className="secondary" disabled={index >= pages - 1} onClick={() => onPage(index + 1)}>Next</button>
    </nav>}
  </>;
}
