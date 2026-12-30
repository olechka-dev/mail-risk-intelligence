import { messageHeadersSchema, type MessageHeaders } from "@mail-risk-intelligence/shared";

// A custom Body: field is only meaningful among the leading header lines.
export function findBodyField(text: string) {
  for (const match of text.matchAll(/^.*(?:\r?\n|$)/gm)) {
    const line = match[0];
    const field = /^body:[ \t]*(?:\r?\n)?/i.exec(line);
    if (field) return { index: match.index, bodyStart: match.index + field[0].length };
    const continuation = match.index > 0 && /^[ \t]/.test(line) && /\S/.test(line);
    if (!continuation && !/^[\w-]+:/.test(line)) break;
  }
}

function sentDate(value: string): string | undefined {
  if (messageHeadersSchema.shape.sentAt.safeParse(value).success) return value;
  // For conventional email dates, require an explicit timezone before converting to UTC.
  if (!/\b\d{1,2}\s+[A-Za-z]{3}\s+\d{4}\s+\d{2}:\d{2}(?::\d{2})?\s+(?:[+-]\d{4}|GMT|UTC)$/i.test(value)) return;
  const timestamp = Date.parse(value);
  if (Number.isFinite(timestamp)) return new Date(timestamp).toISOString();
}

export function readTextHeaders(text: string): Partial<MessageHeaders> | undefined {
  const headers: Partial<MessageHeaders> = {};
  const block = text.split(/\r?\n[ \t]*\r?\n/, 1)[0].replace(/\r?\n[ \t]+/g, " ");
  for (const line of block.split(/\r?\n/)) {
    const field = /^([\w-]+):[ \t]*(.*)$/.exec(line);
    if (!field) break;
    const value = field[2].trim();
    if (!value) continue;
    switch (field[1].toLowerCase()) {
      case "from":
        headers.sender = value;
        break;
      case "to": {
        // Keep commas in quoted display names inside the same recipient.
        const recipients = value.match(/(?:"(?:\\.|[^"\\])*"|[^,"])+/g) ?? [];
        headers.recipients = (headers.recipients ?? []).concat(recipients.map(s => s.trim()).filter(Boolean));
        break;
      }
      case "subject":
        headers.subject = value;
        break;
      case "date": {
        const date = sentDate(value);
        if (date) headers.sentAt = date;
        break;
      }
    }
  }
  return Object.keys(headers).length ? headers : undefined;
}
