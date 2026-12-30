import { createApp } from "./app.js";
import type { ServerConfig } from "./config.js";
import { GraphService } from "./graph/graph-service.js";
import { IngestionService } from "./ingestion/ingestion-service.js";
import { SeedInitializer } from "./ingestion/seed-initializer.js";
import { createLogger } from "./logger.js";
import { createExtractionAgent } from "./pipeline/agents/extraction-agent.js";
import { createRiskAgent } from "./pipeline/agents/risk-agent.js";
import { PipelineOrchestrator } from "./pipeline/pipeline-orchestrator.js";
import { InMemoryEmailRepository } from "./storage/in-memory-email-repository.js";

export function bootstrap(config: ServerConfig, log = createLogger(config)) {
  const { groq } = config;
  const repository = new InMemoryEmailRepository();
  const ingestion = new IngestionService(repository, log);
  const initializer = new SeedInitializer(ingestion, log);
  const app = createApp({ repository, ingestion, graph: new GraphService(repository), log });
  const pipeline = groq && new PipelineOrchestrator(repository, {
    extract: createExtractionAgent(groq),
    assess: createRiskAgent(groq),
  }, log);
  return { app, repository, initializer, pipeline };
}
