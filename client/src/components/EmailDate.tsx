const formatter = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });

export function EmailDate({ sentAt, receivedAt }: { sentAt?: string | null; receivedAt: string }) {
  const value = sentAt ?? receivedAt;
  // A calendar date has no timezone; render it as local midnight.
  const date = new Date(value.length === 10 ? value + "T00:00:00" : value);
  return <time dateTime={value}>{sentAt ? "" : "Received "}{formatter.format(date)}</time>;
}
