# Mail Risk Intelligence

A mailbox triage app for compliance reviewers. It extracts facts from emails and attachments, assesses risk, and links people and organizations across messages in an interactive knowledge graph.

## Run locally

From the repository root, use npm with Node.js 22.12+ (22.x) or 24+. Copy `.env.example` to `.env` and set `GROQ_API_KEY` and `GROQ_MODEL` to use a Groq model with strict JSON Schema support. If either is blank, the inbox runs and emails remain queued.

```sh
npm ci
npm run dev
```

Vite serves the client at `http://localhost:5173` by default. The Express API defaults to `http://localhost:3000/api`.

## Architecture

The React client (`client/`) talks to an Express modular monolith (`server/`). Both use the Zod schemas and TypeScript types in `shared/`.

**Server lifecycle.** The entry point in `server/src/index.ts` loads environment settings once through `config.ts`. `bootstrap.ts` builds the services and optional pipeline, and `app.ts` wires the HTTP routes. Importing these modules leaves the mailbox, network and timers untouched. Startup imports the seed mailbox and opens the HTTP listener before starting the worker. On SIGINT or SIGTERM, the server stops accepting requests and polling, then waits for active requests and the current email to finish.

**Two paths into one inbox.** At startup, `SeedInitializer` reads the configured mock mailbox and submits each JSON record to `IngestionService`. During use, `EmailController` sends pasted text and file uploads from `POST /api/emails` to that same service. Ingestion decodes uploads, normalizes headers, body and attachment text, and inserts a queued record.

**Storage and processing rules.** The `EmailRepository` contract groups four interfaces for ingestion, inbox reads, pipeline updates and graph reads. Each caller depends only on the operations it uses. `InMemoryEmailRepository` owns the mailbox, seed deduplication and FIFO queue. It claims an email and updates its state in one synchronous operation. Pure functions in `domain/email-processing.ts` validate transitions, while `domain/email-projections.ts` selects the fields for inbox summaries and graph construction.

**Two agents per email.** `PipelineOrchestrator` polls the repository every 10 seconds, claims one queued email, and runs two Groq agents in sequence.

1. **Extraction agent** reads the email and attachment text and returns structured headers, a short summary, and facts such as amounts, dates and account references.
2. **Risk and graph agent** receives the validated extraction and returns a risk level, rationale, tags, entities and directed relationships.

Server startup supplies both agents through `PipelineAgents`. Each adapter uses its shared Zod schema to generate the Groq response format and validate the returned JSON. The pipeline receives typed results, controls retries and deadlines, and records failures using shared `AgentError` codes. Each transition validates the combined email record against the shared schema before the repository saves it.

Before assessment, each fact’s quote must appear in the cited email body or a uniquely named, readable attachment. The quote must contain the extracted value. Both comparisons ignore case and collapse runs of whitespace. A single unsupported fact fails extraction.

**Reading results.** The client polls the email API about every 10 seconds while displayed emails are pending, refreshing the inbox and selected detail. Opening the graph calls `GET /api/graph`. `GraphService` aggregates completed analyses on demand and links nodes and relationships back to their source emails.

## Server diagnostics

`npm run dev` prints compact Pino events with expanded error details in the server console. Set `LOG_FORMAT=json` for one JSON object per line. JSON is the default with `NODE_ENV=production`. Set `LOG_FORMAT=pretty` to select the console format explicitly.

To trace a submission, find the response's `X-Request-Id` in the logs. The `http.accepted` event connects that request to an `emailId`. For seed data, start with `seed.ingested`. Search for the same email ID to follow extraction and risk assessment.

- `stage.completed` means the result passed validation and was saved. `stage.retry` records the failed attempt and the delay before retrying. `stage.failed` records a terminal failure. Attempts start at 1 for each stage. The stage's `durationMs` includes time spent waiting to retry.
- On failure, check `stage`, `operation`, `category` and `error.message`. For example, `extracting` with operation `save` and category `invalid_output` can mean that a quote failed evidence validation. Look for field paths and reasons in `issues` on the error or its cause.
- For a Groq rejection, `error.provider` includes the original diagnostic message, status, type, code and provider request ID when available. Transport failures retain their underlying `error.cause`. The provider request ID identifies one model call and is separate from the API's request ID.

Express error middleware maps application codes to HTTP statuses and public messages. Diagnostic details stay on the server. The logger omits request and response bodies, generated content and arbitrary error properties. It filters credentials and recognizable input echoes, and may omit or shorten a provider message. Treat logs as sensitive because third-party messages are free-form.

## Assumptions and constraints

- The mailbox, queue, and results live in server memory. Restarting the server discards uploads and analysis results and imports the seed file again.
- Each submission is limited to **1 MiB**, including multipart overhead. TXT files must be UTF-8. PDFs need a readable text layer. EML uploads support MIME email and readable TXT or PDF attachments.
- Ingestion allows **100,000 characters** of analysis input per email across body text, parsed header values, attachment names and extracted text. Larger submissions receive HTTP 413 before queueing. Oversized seed rows are skipped.
- For pasted text, TXT, PDF and custom EML exports, `Body:` separates the body only in the initial header block. The record keeps the full decoded text and uses `bodyStart` to identify the portion used for extraction and evidence checks. Standard MIME messages keep their decoded body intact, including literal `Body:` lines. Original file bytes are not retained.
- For a date-only header, use a value such as `Date: 2026-07-15`.
- Attachment status distinguishes extracted text, unsupported formats, unreadable files and unavailable seed text.
- Analysis sends content to Groq and depends on its availability and rate limits. Each stage has a 30-second deadline and can retry a transient failure once within that deadline. Risk ratings are model assessments for a reviewer to interpret.

## Graph identity rules

`server/src/domain/entity-resolver.ts` matches entities of the same kind. It normalizes Unicode to NFC, trims labels and collapses whitespace for matching. The graph displays the first matching label and retains all source email IDs.

- **People** link across messages only when the label contains a single explicit mailbox, such as `sam@example.org` or `Sam <sam@example.org>`. Mailboxes match case-insensitively. A name alone stays local to its email and entity ID, even when another message mentions the same name and organization.
- **Organizations** match by case-insensitive name. **Locations** match by case-sensitive label. A mailbox used as a label takes precedence for either kind.
- **Accounts** match by mailbox, numeric identifier of at least five digits, IBAN-like identifier or exact account code. Numeric and IBAN-like identifiers ignore spaces and hyphens and retain leading zeros. IBAN-like identifiers ignore case. Masked references and short numeric suffixes stay local.
- **Amounts** always stay local. Relationships merge only when both resolved endpoints, direction and predicate match.

## Development commands

`npm run build` builds all workspaces. Run `npm run typecheck` for TypeScript checks and `npm test` for the server’s Vitest suite.
