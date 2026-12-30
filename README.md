# Mail Risk Intelligence

A mailbox triage app for compliance reviewers. Review an email’s risk assessment, check extracted facts against quoted evidence, and explore connections across messages in a knowledge graph.

## Run locally

Use npm with Node.js 22.12+ (22.x) or 24+. Copy [`.env.example`](.env.example) to `.env` in the repository root.

- **Browse the sample inbox** by leaving the Groq settings blank. Emails stay queued.
- **Enable analysis** with `GROQ_API_KEY` and a `GROQ_MODEL` that supports strict JSON Schema. Use synthetic data. The worker sends queued messages and readable attachments to Groq, including the sample mailbox.

```sh
npm ci
npm run dev
```

Open [the inbox](http://localhost:5173). The API defaults to `http://localhost:3000/api`. Restart the server after changing `.env`.

## Architecture

The Express server is a **modular monolith**. The API and background worker share one mailbox in a single process. The API acknowledges each submission as soon as it is queued, and the client refreshes pending results.

| Component | Responsibility |
| --- | --- |
| [React client](client/src/) | Submit mail, inspect evidence and risk, and navigate from graph nodes to source emails. |
| [HTTP API](server/src/http/) and [ingestion](server/src/ingestion/) | Serve inbox and graph requests, decode submissions, and queue mail. |
| [Processing pipeline](server/src/pipeline/) | Coordinate extraction and risk assessment, including retries and deadlines. |
| [LLM agents](server/src/llm/) | Build prompts, call Groq, and validate model responses. |
| [Domain](server/src/domain/) and [storage](server/src/storage/) | Enforce processing and identity rules and keep the mailbox and queue in memory. |
| [Graph service](server/src/graph/) | Combine completed analyses into a graph with links to the contributing emails. |
| [Shared schemas](shared/src/schemas/) | Define types and validation rules for API data, evidence, and model output. |

See [ARCHITECTURE.md](ARCHITECTURE.md) for diagrams, design decisions, failure handling, and scaling trade-offs.

## Working with mail

- Paste text or upload UTF-8 TXT, EML, or a PDF with selectable text. EML attachments support TXT and PDF.
- Each submission allows **1 MiB** including multipart overhead and **100,000 decoded characters** of analysis input.
- Restarting clears uploads and results and reloads the configured seed mailbox. Risk ratings guide human review.

## Development

| Command | Purpose |
| --- | --- |
| `npm test` | Run server tests. The live Groq check is opt-in. |
| `npm run typecheck` | Check TypeScript across all workspaces. |
| `npm run build` | Build shared schemas, server, and client. |

To [trace a submission](ARCHITECTURE.md#tracing-a-failure), find its `X-Request-Id` in the server logs, then search by `emailId`.
