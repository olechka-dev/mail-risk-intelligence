import { extname } from "node:path";
import { simpleParser } from "mailparser";
import { AttachmentIssue, type Attachment } from "@mail-risk-intelligence/shared";
import { ApplicationError } from "../application-error.js";
import { findBodyField } from "./text-headers.js";

interface DecodedUpload {
  source: "txt" | "eml" | "pdf";
  text: string;
  headerText?: string;
  bodyStart?: number;
  attachments: Attachment[];
}

function readUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (cause) {
    throw new ApplicationError("invalid_input", "The .txt file must contain UTF-8 text.", { cause });
  }
}

async function readPdf(bytes: Uint8Array): Promise<string> {
  const { extractText } = await import("unpdf");
  let pages: string[];
  try {
    ({ text: pages } = await extractText(new Uint8Array(bytes)));
  } catch (cause) {
    throw new ApplicationError("invalid_input", "Could not read the PDF. Provide a valid PDF without a password.", { cause });
  }
  const text = pages.join("\n");
  if (!text.trim()) throw new ApplicationError("invalid_input", "The PDF contains no selectable text.");
  return text;
}

type AttachmentErrorHandler = (index: number, error: Error) => void;

async function readEml(bytes: Uint8Array, onAttachmentError: AttachmentErrorHandler): Promise<DecodedUpload> {
  let message = Buffer.from(bytes);
  // Some exported messages use the TXT-style Body: field in place of the MIME blank line.
  // Latin-1 keeps byte offsets intact while locating the boundary, without decoding the payload.
  const marker = findBodyField(message.toString("latin1"));
  if (marker) {
    message = Buffer.concat([message.subarray(0, marker.index), Buffer.from("\r\n"), message.subarray(marker.index)]);
  }
  const mail = await simpleParser(message, { skipTextToHtml: true, keepCidLinks: true })
    .catch(cause => { throw new ApplicationError("invalid_input", "Could not read the EML message.", { cause }); });
  if (!marker && !mail.headerLines.some(field => field.key)) {
    throw new ApplicationError("invalid_input", "The EML file has no message headers.");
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
    try {
      let extractedText: string;
      if (extension === ".pdf" || file.contentType === "application/pdf") extractedText = await readPdf(file.content);
      else if (extension === ".txt" || file.contentType === "text/plain") extractedText = readUtf8(file.content);
      else {
        attachments.push({ filename, status: AttachmentIssue.Unsupported });
        continue;
      }
      if (!extractedText.trim() || extractedText.includes("\0")) {
        throw new ApplicationError("invalid_input", "Attachment text is blank or binary.");
      }
      attachments.push({ filename, status: "extracted", extractedText });
    } catch (error) {
      if (!(error instanceof ApplicationError)) throw error;
      onAttachmentError(attachments.length, error);
      attachments.push({ filename, status: AttachmentIssue.Unreadable });
    }
  }
  const text = mail.text ?? "";
  return {
    source: "eml", text, bodyStart: marker && findBodyField(text)?.bodyStart,
    headerText: headerLines.join("\n"), attachments,
  };
}

export async function decodeUpload(filename: string, bytes: Uint8Array, onAttachmentError: AttachmentErrorHandler): Promise<DecodedUpload> {
  switch (extname(filename).toLowerCase()) {
    case ".txt": return { source: "txt", text: readUtf8(bytes), attachments: [] };
    case ".pdf": return { source: "pdf", text: await readPdf(bytes), attachments: [] };
    case ".eml": return readEml(bytes, onAttachmentError);
    default: throw new ApplicationError("unsupported_format", "Upload a TXT, EML, or PDF file.");
  }
}
