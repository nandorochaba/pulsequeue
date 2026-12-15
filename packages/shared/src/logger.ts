import { randomUUID } from "node:crypto";
import type { LogLevel, StructuredLogEntry } from "./types.js";

const SENSITIVE_KEY_PATTERN = /(password|secret|token|authorization|apiKey|hash|cookie)/i;

function redactSensitive(input: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      output[key] = "[REDACTED]";
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      output[key] = redactSensitive(value as Record<string, unknown>);
    } else {
      output[key] = value;
    }
  }
  return output;
}

export function createLogger(service: StructuredLogEntry["service"]) {
  function log(
    level: LogLevel,
    message: string,
    context?: Omit<StructuredLogEntry, "timestamp" | "level" | "service" | "message" | "correlationId"> & {
      correlationId?: string;
    }
  ): void {
    const entry: StructuredLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      service,
      correlationId: context?.correlationId ?? randomUUID(),
      message,
      ...(context?.jobId ? { jobId: context.jobId } : {}),
      ...(context?.queueId ? { queueId: context.queueId } : {}),
      ...(context?.projectId ? { projectId: context.projectId } : {}),
      ...(context?.meta ? { meta: redactSensitive(context.meta) } : {}),
    };

    const serialized = JSON.stringify(entry);
    if (level === "error") {
      console.error(serialized);
    } else if (level === "warn") {
      console.warn(serialized);
    } else {
      console.log(serialized);
    }
  }

  return {
    debug: (message: string, context?: Parameters<typeof log>[2]) => log("debug", message, context),
    info: (message: string, context?: Parameters<typeof log>[2]) => log("info", message, context),
    warn: (message: string, context?: Parameters<typeof log>[2]) => log("warn", message, context),
    error: (message: string, context?: Parameters<typeof log>[2]) => log("error", message, context),
  };
}
