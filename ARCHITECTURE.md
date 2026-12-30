# Architecture

[Run the project](README.md#run-locally) · [Processing](#processing-one-email) · [Evidence](#evidence-integrity) · [Graph](#entity-identity) · [Diagnostics](#tracing-a-failure) · [Scaling](#persistence-and-scaling)

Reviewers need to trace findings back to their sources. The server keeps decoded text, checks each fact’s citation before risk assessment, and links graph nodes and edges to the contributing emails.

## Components

```mermaid
flowchart TB
    UI[React inbox and graph] -->|HTTP| API
    subgraph Server [Express server process]
        API[HTTP controllers] -->|Submit| Ingest[Ingestion service]
        Seed[Seed initializer] --> Ingest
        API -->|Inbox and detail| Store[(In-memory mailbox and FIFO queue)]
        Ingest -->|Enqueue| Store
        API -->|Graph| Graph[Graph service]
        Graph -->|Read completed analyses| Store
        Graph --> Resolver[Entity resolver]
        Worker[Pipeline orchestrator] -->|Claim and save| Store
        Store --> Rules[Processing transitions]
        Worker --> Agents[Extraction and risk agents]
    end
    Agents -->|Structured requests| Groq[Groq API]
```

A **modular monolith** keeps local setup simple. One process can claim an email and change its state atomically without a separate broker. The API and worker share resources and restart together.

[Bootstrap](server/src/bootstrap.ts) injects narrow [repository interfaces](server/src/contracts/email-repository.ts) and interchangeable [agents](server/src/contracts/pipeline-agents.ts). Tests can run the worker with deterministic agents. The client and API share [Zod schemas](shared/src/schemas/) for validation and TypeScript types.

[Startup](server/src/index.ts) imports seed mail through the same ingestion service, opens the HTTP listener, then starts the worker if Groq is configured. Shutdown waits for active requests and the current email.

## Processing one email

```mermaid
sequenceDiagram
    participant UI as Client
    participant API as API and ingestion
    participant DB as Repository
    participant W as Worker
    participant AI as Agents via Groq

    UI->>API: POST /api/emails
    API->>API: Decode and validate
    API->>DB: Insert as queued
    DB-->>API: Email ID and state
    API-->>UI: 202 Accepted with email ID
    Note over DB,W: On the next idle worker tick
    W->>DB: Claim oldest queued email
    DB-->>W: Email in extracting state
    W->>AI: Extract from body, headers and attachments
    AI-->>W: Schema-validated extraction
    W->>DB: Save extraction and check evidence
    alt Unsupported fact
        DB-->>W: Reject transition
        W->>DB: Record extraction failure
    else Evidence checks pass
        DB-->>W: Saved in assessing state
        W->>AI: Assess the validated extraction
        AI-->>W: Risk assessment and graph data
        W->>DB: Save analysis and mark complete
    end
    UI->>API: GET /api/emails/:id
    API->>DB: Read current record
    DB-->>API: State and available results
    API-->>UI: Email detail
```

The [worker](server/src/pipeline/pipeline-orchestrator.ts) checks the queue every 10 seconds and processes one email at a time. The [inbox](client/src/pages/InboxPage.tsx) independently refreshes pending mail about every 10 seconds. Reviewers can open queued mail immediately.

### Processing states

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> extracting : Claim
    extracting --> assessing : Save verified extraction
    assessing --> complete : Save valid analysis
    extracting --> failed : Extraction failure
    assessing --> failed : Assessment failure
    complete --> [*]
    failed --> [*]
```

[Domain functions](server/src/domain/email-processing.ts) reject stale transitions and validate the new record before storage replaces the old one. A failed record carries the stage and a public reason. Assessment failure preserves the extraction for inspection. Only completed records can carry an analysis or contribute to the graph.

## Why two model calls?

Extraction produces headers, a neutral summary, and quoted facts. Parsed headers take precedence over model guesses. Assessment receives only the validated extraction and produces the rating, rationale, tags, entities, and relationships.

This split lets the server reject unsupported facts before they influence a rating. It costs a second call, and the assessor cannot recover context the extractor omitted.

### Evidence integrity

[Ingestion](server/src/ingestion/ingestion-service.ts) retains decoded text and discards file bytes. A custom `Body:` field sets `bodyStart` only in the leading header block. Standard MIME bodies are already separate. The 100,000-character budget covers the body, parsed header values, attachment names, and extracted text.

The [record schema](shared/src/schemas/email-record.ts) checks each fact against the same body slice used for extraction or a uniquely named attachment with extracted text. Unsupported, unreadable, and unavailable attachments cannot supply evidence. The source must contain the quote, and the quote must contain the value. Both comparisons ignore case and collapse whitespace.

For example, a body of `Pay USD 50` supports the quote `pay usd 50`. A fabricated quote of `Pay USD 500` blocks assessment. **Substring matching has limits.** The value `50` also appears inside `500`, and a payment request alone cannot establish that a transfer occurred.

### Unreliable model output

- The [Groq adapter](server/src/llm/groq-structured.ts) derives strict JSON formats from shared schemas and detects refusals, truncation, and malformed JSON. Agents validate responses locally. The [risk schema](shared/src/schemas/risk-analysis.ts) requires unique entity IDs and valid relationship endpoints within each email.
- Each stage’s model calls share a [30-second deadline](server/src/pipeline/run-agent.ts). Network failures, HTTP 429, and provider 5xx errors allow one retry within that deadline, without changing state. Invalid output, unsupported evidence, and refusals fail immediately.
- Both prompts treat document instructions as untrusted content. Schema and evidence checks cannot guarantee a correct summary, risk judgment, or inferred relationship.

## Entity identity

On `GET /api/graph`, [GraphService](server/src/graph/graph-service.ts) rebuilds the graph from completed analyses. The [resolver](server/src/domain/entity-resolver.ts) matches only within an entity kind. It normalizes Unicode to NFC and collapses whitespace. A single explicit mailbox takes precedence for every kind except amounts and matches case-insensitively.

| Kind | Matching rule |
| --- | --- |
| Person | Two mentions of `Sam` stay separate. `Sam <sam@example.org>` and `SAM@example.org` link across emails. |
| Organization | Match names case-insensitively. Unrelated organizations with identical names can merge. |
| Location | Match labels case-sensitively. |
| Account | Match numeric identifiers of at least five digits or IBAN-like identifiers ignoring spaces and hyphens. Preserve leading zeros and fold IBAN case. Match recognized account codes exactly. Masked or ambiguous references stay local. |
| Amount | Always local, even when currency and value match. |

Local identity uses both email ID and entity ID. The graph keeps the first matching display label and all contributing email IDs. Edges merge only when the resolved source, predicate, and destination match in that direction.

## Tracing a failure

Follow `X-Request-Id` to `http.accepted`, then use `emailId` across worker events. For imports, start at `seed.ingested`. Pino defaults to readable console output locally and JSON in production. Override with `LOG_FORMAT=pretty` or `json`.

- `stage.retry` records the failed attempt and delay. `stage.completed` follows a successful save. Attempts start at one per stage, and `durationMs` includes retry waits.
- On `stage.failed`, inspect `stage`, `operation`, `category`, and `error.message`. For example, `extracting` with `save` and `invalid_output` can indicate a failed evidence check. Validation issues include the field path and reason.
- `error.provider` carries available Groq diagnostics and its request ID for that model call. `error.cause` preserves underlying errors. If recording the failure itself fails, `stage.failure_not_saved` identifies the second error and the record may remain in progress.

[Request logging](server/src/http/request-logging.ts) assigns a request ID and tracks timing. The [Express error handler](server/src/http/error-handler.ts) maps application codes to HTTP statuses and safe client messages. The [logger](server/src/logger.ts) excludes raw payloads and filters credentials and recognizable input echoes. Treat logs as sensitive because provider messages are free-form.

## Persistence and scaling

The [in-memory repository](server/src/storage/in-memory-email-repository.ts) keeps setup simple and makes the sample mailbox repeatable. It deduplicates seeds by ID and claims the oldest queued record in one synchronous operation. Memory grows with the mailbox, and a restart loses all processing state.

| Pressure | Next architectural change |
| --- | --- |
| Durable storage | Implement the repository contracts with a database. Make synchronous writes and graph reads asynchronous, await them in callers, and enforce a unique seed ID. |
| Concurrent workers and crash recovery | Claim a queued row and change its state in one transaction. Use expiring leases and conditional writes so a late worker cannot overwrite a newer attempt. Keep model calls outside transactions. |
| Queue latency | Wake the worker on insertion and keep polling for recovery. Bound concurrency to the provider’s rate limits. |
| Large graphs | Maintain an incremental projection of completed analyses with source email IDs to avoid scanning the mailbox on every graph request. |
