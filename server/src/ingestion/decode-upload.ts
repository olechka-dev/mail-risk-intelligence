import { extname } from "node:path";
import { simpleParser } from "mailparser";
import type { Attachment } from "@mail-risk-intelligence/shared";
import { IngestionInputError } from "./ingestion-input-error.js";

interface DecodedUpload {
  source: "txt" | "eml" | "pdf";
  text: string;
  headerText?: string;
  attachments: Attachment[];
}

function readUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new IngestionInputError("invalid_input", "The .txt file must contain UTF-8 text.");
  }
}

async function readPdf(bytes: Uint8Array): Promise<string> {
  const { extractText } = await import("unpdf");
  let pages: string[];
  try {
    ({ text: pages } = await extractText(new Uint8Array(bytes)));
  } catch {
    throw new IngestionInputError("invalid_input", "Could not read the PDF. Provide a valid PDF without a password.");
  }
  const text = pages.join("\n");
  if (!text.trim()) throw new IngestionInputError("invalid_input", "The PDF contains no selectable text.");
  return text;
}

async function readEml(bytes: Uint8Array): Promise<DecodedUpload> {
  let message = Buffer.from(bytes);
  // Some exported messages use the TXT-style Body: field in place of the MIME blank line.
  // Latin-1 keeps byte offsets intact while locating the boundary, without decoding the payload.
  const headerBlock = message.toString("latin1").split(/\r?\n\r?\n/, 1)[0];
  const bodyIndex = headerBlock.search(/^body:/im);
  if (bodyIndex >= 0) {
    message = Buffer.concat([message.subarray(0, bodyIndex), Buffer.from("\r\n"), message.subarray(bodyIndex)]);
  }
  const mail = await simpleParser(message, { skipTextToHtml: true, keepCidLinks: true })
    .catch(() => { throw new IngestionInputError("invalid_input", "Could not read the EML message."); });
  if (bodyIndex < 0 && !mail.headerLines.some(field => field.key)) {
    throw new IngestionInputError("invalid_input", "The EML file has no message headers.");
  }

  // Use decoded names and subject, but leave date interpretation to the TXT header parser.
  const recipients = Array.isArray(mail.to) ? mail.to.map(group => group.text).join(", ") : mail.to?.text;
  const headerLines: string[] = [];
  for (const [key, value] of [["From", mail.from?.text], ["To", recipients], ["Subject", mail.subject]]) {
    if (value) headerLines.push(`${key}: ${value.replace(/[\r\n]+/g, " ")}`);
  }
  const date = mail.headerLines.find(field => field.key === "date");
  if (date) headerLines.push(date.line);

  const attachments: Attachment[] = [];
  for (const file of mail.attachments) {
    const filename = file.filename || `Attachment ${attachments.length + 1}`;
    const extension = extname(filename).toLowerCase();
    let extractedText: string | undefined;
    try {
      if (extension === ".pdf" || file.contentType === "application/pdf") extractedText = await readPdf(file.content);
      else if (extension === ".txt" || file.contentType === "text/plain") extractedText = readUtf8(file.content);
    } catch (error) {
      // Keep an unreadable attachment's name so the rest of the email can still be ingested.
      if (!(error instanceof IngestionInputError)) throw error;
    }
    attachments.push({ filename, extractedText });
  }
  return { source: "eml", text: mail.text ?? "", headerText: headerLines.join("\n"), attachments };
}

export async function decodeUpload(filename: string, bytes: Uint8Array): Promise<DecodedUpload> {
  switch (extname(filename).toLowerCase()) {
    case ".txt": return { source: "txt", text: readUtf8(bytes), attachments: [] };
    case ".pdf": return { source: "pdf", text: await readPdf(bytes), attachments: [] };
    case ".eml": return readEml(bytes);
    default: throw new IngestionInputError("unsupported_format", "Upload a TXT, EML, or PDF file.");
  }
}
