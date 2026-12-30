import express from "express";
import cors from "cors";
import { GraphService } from "./graph/graph-service.js";
import { createGraphController } from "./routes/graph-controller.js";
import { IngestionService } from "./ingestion/ingestion-service.js";
import { SeedInitializer } from "./ingestion/seed-initializer.js";
import { getGroqConfig } from "./llm/groq-structured.js";
import { extract } from "./pipeline/agents/extraction-agent.js";
import { assess } from "./pipeline/agents/risk-agent.js";
import { startPipeline } from "./pipeline/start-pipeline.js";
import { createEmailController } from "./routes/email-controller.js";
import { EmailRepository } from "./storage/email-repository.js";


export const app = express();
app.use(cors());

const repository = new EmailRepository();
app.locals.emailRepository = repository;
const ingestionService = new IngestionService(repository);
app.use("/api/emails", createEmailController(repository, ingestionService));
app.use("/api/graph", createGraphController(new GraphService(repository)));
const initializer = new SeedInitializer(ingestionService);
const summary = await initializer.initialize();
console.info("Seed ingestion summary:", summary);
const pipeline = startPipeline(repository, getGroqConfig() ? { extract, assess } : undefined);
if (!pipeline) console.info("Pipeline idle: configure GROQ_API_KEY and GROQ_MODEL. Emails remain queued.");

const port = Number(process.env.PORT ?? 3000);
const server = app.listen(port, () => {
  console.log(`API listening on port ${port}`);
});

function shutdown() {
  void pipeline?.stop();
  server.close();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
