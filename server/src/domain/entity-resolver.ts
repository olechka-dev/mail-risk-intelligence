import type { Entity } from "@mail-risk-intelligence/shared";

/** Only the identity key is normalized. The graph keeps the original display label. */
export function resolveEntityKey({ kind, label, id }: Entity, emailId: string): string[] {
  const normalized = label.normalize("NFC").trim().replace(/\s+/gu, " ");
  const address = /^[^<>@]*<([^<>]+)>$/.exec(normalized)?.[1] ?? normalized;
  if (kind !== "amount" && /^[^\s<>@,;:*]+@[^\s<>@,;:*]+$/.test(address)) {
    return [kind, "email", address.toLowerCase()];
  }
  if (kind === "organization") return [kind, "label", normalized.toLowerCase()];
  if (kind === "location") return [kind, "label", normalized];
  if (kind === "account") {
    const identifier = normalized.replace(/^(?:account(?: number)?|acct|iban)[:#\s]+/i, "");
    const number = identifier.replace(/[ -]/g, "");
    const fullNumber = /^\d+(?:[ -]\d+)*$/.test(identifier) && number.length >= 5;
    const iban = /^[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9])+$/i.test(identifier)
      && number.length >= 15 && number.length <= 34 && !/x{2,}/i.test(number);
    if (fullNumber || iban) return [kind, "account", number.toUpperCase()];

    const accountCode = /^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/i.test(identifier)
      && /\d/.test(identifier) && !/(?:^x|xx|x\d|\dx|last|ending|suffix|mask|redact|hidden|partial)/i.test(identifier);
    if (accountCode) return [kind, "code", identifier];
  }

  // Names alone, amounts and ambiguous accounts cannot establish a cross-email identity.
  return [kind, "local", emailId, id];
}
