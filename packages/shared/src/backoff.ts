import type { BackoffPolicy } from "./types.js";

/**
 * Calcula o atraso da próxima tentativa com backoff exponencial limitado por maxDelayMs.
 */
export function computeExponentialBackoffMs(
  attemptNumber: number,
  policy: BackoffPolicy
): number {
  const safeAttempt = Math.max(1, attemptNumber);
  const raw = policy.initialDelayMs * Math.pow(policy.multiplier, safeAttempt - 1);
  return Math.min(Math.round(raw), policy.maxDelayMs);
}
