import { app } from "./app.js";
import { IngestionService } from "./ingestion/ingestion-service.js";
import { SeedInitializer } from "./ingestion/seed-initializer.js";
import { EmailRepository } from "./storage/email-repository.js";

const repository = new EmailRepository();
app.locals.emailRepository = repository;
const ingestionService = new IngestionService(repository);
const initializer = new SeedInitializer(ingestionService);
const summary = await initializer.initialize();
console.info("Seed ingestion summary:", summary);

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`API listening on port ${port}`);
});
