import type { PipelineAgents } from "../contracts/pipeline-agents.js";
import type { EmailRepository } from "../storage/email-repository.js";
import { PipelineOrchestrator } from "./pipeline-orchestrator.js";

export function startPipeline(repository: EmailRepository, agents?: PipelineAgents): PipelineOrchestrator | undefined {
  if (!agents) return;
  const worker = new PipelineOrchestrator(repository, agents);
  worker.start();
  return worker;
}
