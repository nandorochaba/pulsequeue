export type JobStatus =
  | "WAITING"
  | "ACTIVE"
  | "COMPLETED"
  | "FAILED"
  | "DELAYED"
  | "WAITING_RETRY";

export type QueueStatus = "ACTIVE" | "PAUSED";

export type OrgRole = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface BackoffPolicy {
  maxAttempts: number;
  initialDelayMs: number;
  multiplier: number;
  maxDelayMs: number;
}

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  service: "api" | "worker" | "dashboard";
  correlationId: string;
  message: string;
  jobId?: string;
  queueId?: string;
  projectId?: string;
  meta?: Record<string, unknown>;
}
