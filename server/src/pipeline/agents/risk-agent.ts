import { riskAnalysisSchema } from "@mail-risk-intelligence/shared";
import type { GroqConfig } from "../../config.js";
import { AgentError, type PipelineAgents } from "../../contracts/pipeline-agents.js";
import { requestStructuredJson } from "../../llm/groq-structured.js";
import { riskPrompt, riskResponseFormat } from "./risk-prompt.js";

export function createRiskAgent(config: GroqConfig): PipelineAgents["assess"] {
  return async (extraction, signal) => {
    const { output, provider } = await requestStructuredJson(config, {
      systemPrompt: riskPrompt, input: extraction, responseFormat: riskResponseFormat, signal,
    });
    const analysis = riskAnalysisSchema.safeParse(output);
    if (!analysis.success) {
      throw new AgentError("invalid_output", "Assessment does not match the risk and graph schema.", { provider, cause: analysis.error });
    }
    return analysis.data;
  };
}
