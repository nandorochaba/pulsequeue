import { randomUUID } from "node:crypto";
import type { LogLevel, StructuredLogEntry } from "./types.js";

const SENSITIVE_KEY_PATTERN =
  /(password|passwd|secret|token|authorization|api[-_]?key|hash|cookie|signature|private[-_]?key|credential)/i;

const SENSITIVE_VALUE_PATTERNS: RegExp[] = [
  /pq_(live|test)_[a-zA-Z0-9_]+/g,
  /whsec_[a-zA-Z0-9_]+/g,
  /Bearer\s+[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/gi,
  /\beyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\b/g,
];

function redactStringValue(input: string): string {
  let result = input;
  for (const pattern of SENSITIVE_VALUE_PATTERNS) {
    result = result.replace(pattern, "[REDACTED]");
  }
  return result;
}

export function redactSensitiveValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[TRUNCATED]";
  if (typeof value === "string") {
    return redactStringValue(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveValue(item, depth + 1));
  }
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        output[key] = "[REDACTED]";
      } else {
        output[key] = redactSensitiveValue(val, depth + 1);
      }
    }
    return output;
  }
  return value;
}

export function createLogger(service: StructuredLogEntry["service"]) {
  function log(
    level: LogLevel,
    message: string,
    context?: Omit<
      StructuredLogEntry,
      "timestamp" | "level" | "service" | "message" | "correlationId"
    > & {
      correlationId?: string;
    }
  ): void {
    const entry: StructuredLogEntry = {
      timestamp: new Date().toISOString(),
      level,
      service,
      correlationId: context?.correlationId ?? randomUUID(),
      message: redactStringValue(message),
      ...(context?.jobId ? { jobId: context.jobId } : {}),
      ...(context?.queueId ? { queueId: context.queueId } : {}),
      ...(context?.projectId ? { projectId: context.projectId } : {}),
      ...(context?.meta
        ? { meta: redactSensitiveValue(context.meta) as Record<string, unknown> }
        : {}),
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
