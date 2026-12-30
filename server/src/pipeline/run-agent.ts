import { setTimeout as sleep } from "node:timers/promises";
import { AgentError } from "../contracts/pipeline-agents.js";

type AgentCall = (signal: AbortSignal) => Promise<unknown>;

export async function runAgent(invoke: AgentCall): Promise<unknown> {
  const output = await withTimeout(30_000, (signal, checkDeadline) => invokeWithRetry(invoke, signal, checkDeadline));
  return typeof output === "string" ? JSON.parse(output) : output;
}

async function invokeWithRetry(invoke: AgentCall, signal: AbortSignal, checkDeadline: () => number) {
  try {
    return await invoke(signal);
  } catch (error) {
    if (!(error instanceof AgentError) || error.code !== "provider_unavailable") throw error;
    const delay = error.retryAfterMs ?? 1000;
    const remainingMs = checkDeadline();
    if (!Number.isFinite(delay) || delay < 0 || delay >= remainingMs) throw error;
    await sleep(delay, undefined, { signal });
    checkDeadline();
    return invoke(signal);
  }
}

async function withTimeout(
  timeoutMs: number,
  run: (signal: AbortSignal, checkDeadline: () => number) => Promise<unknown>,
) {
  const controller = new AbortController();
  const expiresAt = performance.now() + timeoutMs;
  const error = new AgentError("timeout", "Model call timed out.");

  // A delayed timer can let a retry or result arrive before the timeout callback runs.
  function checkDeadline() {
    const remaining = expiresAt - performance.now();
    if (remaining <= 0) controller.abort(error);
    controller.signal.throwIfAborted();
    return remaining;
  }

  let deadlineTimer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    deadlineTimer = setTimeout(() => {
      reject(error);
      controller.abort(error);
    }, timeoutMs);
  });

  try {
    // Release the worker even if an adapter ignores cancellation.
    const output = await Promise.race([run(controller.signal, checkDeadline), timeout]);
    checkDeadline();
    return output;
  } finally {
    clearTimeout(deadlineTimer!);
  }
}
