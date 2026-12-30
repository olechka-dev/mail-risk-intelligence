import cors from "cors";
import express from "express";
import { ApplicationError } from "./application-error.js";
import type { Logger } from "./logger.js";
import type { EmailReader } from "./contracts/email-repository.js";
import type { GraphService } from "./graph/graph-service.js";
import type { IngestionService } from "./ingestion/ingestion-service.js";
import { createEmailController } from "./http/email-controller.js";
import { errorHandler } from "./http/error-handler.js";
import { createGraphController } from "./http/graph-controller.js";
import { requestLogging } from "./http/request-logging.js";

interface AppDependencies {
  log: Logger;
  repository: EmailReader;
  ingestion: Pick<IngestionService, "ingest">;
  graph: GraphService;
}

export function createApp({ repository, ingestion, graph, log }: AppDependencies) {
  const app = express();
  app.use(requestLogging(log));
  app.use(cors({ exposedHeaders: ["X-Request-Id"] }));
  app.use("/api/emails", createEmailController(repository, ingestion));
  app.use("/api/graph", createGraphController(graph));
  app.use((_request, response) => {
    response.locals.stage = "http.route";
    throw new ApplicationError("not_found", "API route not found.");
  });
  app.use(errorHandler(log));
  return app;
}
