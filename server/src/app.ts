import cors from "cors";
import express from "express";
import type { GraphService } from "./graph/graph-service.js";
import type { IngestionService } from "./ingestion/ingestion-service.js";
import { createEmailController } from "./routes/email-controller.js";
import { createGraphController } from "./routes/graph-controller.js";
import type { EmailRepository } from "./storage/email-repository.js";

interface AppDependencies {
  repository: Pick<EmailRepository, "listEmails" | "getById">;
  ingestion: Pick<IngestionService, "ingest">;
  graph: GraphService;
}

export function createApp({ repository, ingestion, graph }: AppDependencies) {
  const app = express();
  app.use(cors());
  app.use("/api/emails", createEmailController(repository, ingestion));
  app.use("/api/graph", createGraphController(graph));
  return app;
}
