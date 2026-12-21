# Development process

## Original scaffold request

> Scaffold a full-stack project called `mail-risk-intelligence` using npm workspaces. Keep the setup minimalistic and avoid unnecessary dependencies or tooling. Do not create a new root folder, scaffold in the current `mail-risk-intelligence` folder
>
> ## Technology stack
>
> - Frontend: React, TypeScript, Vite
> - Backend: Node.js, Express, TypeScript
> - Shared package: TypeScript, Zod
> - LLM provider: Groq, accessed using native fetch
> - Storage: JSON files
> - Testing: Vitest
>
> ## Project structure
>
> Create three workspaces with independent package.json and TypeScript configurations:
>
> ```text
> client/
>   src/
>     components/
>     pages/
>     api/
>
> server/
>   src/
>     routes/
>     ingestion/
>     pipeline/
>       agents/
>     llm/
>     storage/
>   data/
>   tests/
>
> shared/
>   src/
>     schemas/
>     types/
> ```
>
> ## Dependencies
>
> Install only essential dependencies:
> - Client: React, React DOM, Vite and required React/TypeScript tooling.
> - Server: Express, tsx and Vitest.
> - Shared: Zod.
> - Root: concurrently.
>
> Include required TypeScript type declarations where applicable. Use native Node.js APIs wherever possible.
>
> ## Configuration
>
> - Configure npm workspaces and local shared-package resolution.
> - Configure strict TypeScript.
> - Add a minimal Express server with a health endpoint.
> - Add a minimal React entry page.
> - Create `.gitignore` and `.env.example` with GROQ_API_KEY, GROQ_MODEL and PORT variables.
>
> ## Root scripts
>
> - `dev:client`: start the frontend.
> - `dev:server`: start the backend in watch mode.
> - `dev`: start both applications simultaneously.
> - `build`: build the projects.
> - `typecheck`: run TypeScript checks.
> - `test`: run tests.
>
> Ensure shared code resolves correctly during development and builds.
>
> Do not introduce Nx, Docker, ESLint, Prettier, UI libraries, state management libraries, ORM or agent frameworks.
>
> Do not implement business logic or add placeholder classes. This task is limited to project scaffolding.
>
> Install dependencies and verify that both applications start successfully and TypeScript checks pass.
>
> Create PROCESS.md and document this prompt, key setup decisions, implementation steps and verification results. Maintain it throughout subsequent development.

## Scaffold setup

- Started in the empty project root with Node.js 24.19.0 and npm 11.17.0.
- Use a single npm lockfile and three private ESM packages. Both applications import the health contract by its shared package name.
- Keep Groq configuration on the server side. Reserve directories for JSON storage, ingestion, and the pipeline until a feature needs them.
- The shared package exports its TypeScript source under the `development` condition and compiled ESM by default. Vite and the server watcher can start from a fresh checkout before a build. The root production build compiles `shared` first.
- Express serves `GET /health`. The React entry page requests it using native fetch and validates the response against the shared schema. Vite proxies that path to the configured backend port during development.

## Implementation

1. Added the workspace manifests, per-package TypeScript configurations, and root scripts. Installed dependencies and generated the root `package-lock.json`.
2. Added the health schema, Express route, React page, and a Vitest HTTP test that starts its own server on an ephemeral port.
3. Created the requested directory structure and added ignore rules for dependencies, build output, local environment files, and runtime data.

## Running locally

Use Node.js 22.12+ on the 22.x line or Node.js 24+ and run `npm ci` from the project root after checkout. Run `npm run dev` to start both apps, then open `http://localhost:5173`. The API defaults to port 3000.

To override the port or configure Groq for future development, copy `.env.example` to `.env` at the root. Both development apps use `PORT` for the API. The scaffold runs with the Groq fields empty.

## Verification results

| Check | Result |
| --- | --- |
| `npm install` and `npm ls --depth=0` | Dependencies installed. Both app workspaces resolved the shared package to the local `shared/` directory. npm reported a pending optional approval for the esbuild install script. |
| `npm run typecheck` | All three workspaces passed before any production build. |
| `npm test` | One HTTP health test passed before any production build. |
| `npm run dev` | Vite and the Express watcher started together. The first sandboxed attempt failed during a Windows user lookup in tsx. The retry outside the sandbox succeeded. |
| Development HTTP | The entry HTML, React entry module, and client health module returned HTTP 200. The health module imported the shared source. Direct and proxied requests to `/health` both returned HTTP 200 with `{"status":"ok"}`. |
| `npm run build` | Shared ESM, the server, and the Vite client bundle built successfully. The compiled server returned the expected health response on a separate port. |

## Ongoing maintenance

For each subsequent change, append the request, decisions, implementation steps, and verification results here.
