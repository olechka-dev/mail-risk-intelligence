import type { PipelineAgents } from "../contracts/pipeline-agents.js";
import type { EmailRepository } from "../storage/email-repository.js";
import { PipelineOrchestrator } from "./pipeline-orchestrator.js";

export function startPipeline(repository: EmailRepository, agents?: PipelineAgents): PipelineOrchestrator | undefined {
  if (!process.env.GROQ_API_KEY?.trim() || !process.env.GROQ_MODEL?.trim()) {
    console.info("Pipeline idle: configure GROQ_API_KEY and GROQ_MODEL. Emails remain queued.");
    return;
  }
  if (!agents) {
    console.info("Pipeline idle: agent adapters have not been supplied. Emails remain queued.");
    return;
  }
  const worker = new PipelineOrchestrator(repository, agents);
  worker.start();
  return worker;
}
