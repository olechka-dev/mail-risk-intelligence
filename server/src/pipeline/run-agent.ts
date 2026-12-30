import { setTimeout as sleep } from "node:timers/promises";
import { AgentError } from "../contracts/pipeline-agents.js";

type AgentCall<T> = (signal: AbortSignal) => Promise<T>;
type OnRetry = (error: AgentError, delayMs: number) => void;

export function runAgent<T>(invoke: AgentCall<T>, onRetry?: OnRetry): Promise<T> {
  return withTimeout(30_000, (signal, checkDeadline) => invokeWithRetry(invoke, signal, checkDeadline, onRetry));
}

async function invokeWithRetry<T>(invoke: AgentCall<T>, signal: AbortSignal, checkDeadline: () => number, onRetry?: OnRetry) {
  try {
    return await invoke(signal);
  } catch (error) {
    if (!(error instanceof AgentError) || error.code !== "provider_unavailable") throw error;
    const delay = error.retryAfterMs ?? 1000;
    const remainingMs = checkDeadline();
    if (!Number.isFinite(delay) || delay < 0 || delay >= remainingMs) throw error;
    onRetry?.(error, delay);
    await sleep(delay, undefined, { signal });
    checkDeadline();
    return invoke(signal);
  }
}

async function withTimeout<T>(
  timeoutMs: number,
  run: (signal: AbortSignal, checkDeadline: () => number) => Promise<T>,
) {
  const controller = new AbortController();
  const expiresAt = performance.now() + timeoutMs;
  const error = new AgentError("timeout", `Model call exceeded the ${timeoutMs} ms stage deadline.`);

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
