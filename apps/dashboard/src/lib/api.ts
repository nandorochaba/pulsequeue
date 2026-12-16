const API_BASE = import.meta.env.VITE_API_URL ?? "http://localhost:3333";
const TOKEN_KEY = "pulsequeue_token";

export function getStoredToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(body.error ?? `Erro HTTP ${res.status}`, res.status);
  }
  return body as T;
}

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export interface OrganizationItem {
  id: string;
  name: string;
  slug: string;
  role: string;
  projects: ProjectItem[];
}

export interface ProjectItem {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  description?: string | null;
  isDemo?: boolean;
  createdAt: string;
  _count?: {
    queues: number;
    apiKeys: number;
    webhookEndpoints: number;
  };
}

export interface QueueItem {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  status: "ACTIVE" | "PAUSED";
  concurrency: number;
  maxAttempts: number;
  initialDelayMs: number;
  backoffMult: number;
  maxDelayMs: number;
  createdAt: string;
  stats?: {
    waiting: number;
    active: number;
    completed: number;
    failed: number;
    delayed?: number;
  };
  successRate?: number;
  lastActivityAt?: string | null;
}

export interface JobAttemptItem {
  id: string;
  attemptNum: number;
  status: string;
  durationMs?: number | null;
  errorMessage?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

export interface JobItem {
  id: string;
  queueId: string;
  name: string;
  payload: Record<string, unknown>;
  status: "WAITING" | "ACTIVE" | "COMPLETED" | "FAILED" | "DELAYED" | "WAITING_RETRY" | "CANCELLED";
  priority: number;
  attempts: number;
  maxAttempts: number;
  idempotencyKey?: string | null;
  correlationId: string;
  result?: Record<string, unknown> | null;
  errorMessage?: string | null;
  durationMs?: number | null;
  processedAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  queue?: { id: string; name: string; slug: string };
  attemptHistory?: JobAttemptItem[];
}

export interface DlqItem {
  id: string;
  queueId: string;
  originalJobId: string;
  name: string;
  payload: Record<string, unknown>;
  attempts: number;
  failureReason: string;
  attemptLogs: unknown;
  reprocessedAt?: string | null;
  createdAt: string;
  queue?: { id: string; name: string; slug: string };
}

export interface WebhookEndpointItem {
  id: string;
  url: string;
  description?: string | null;
  events: string[];
  isActive: boolean;
  timeoutMs: number;
  createdAt: string;
  successRate: number;
  totalDeliveries: number;
  lastDeliveryAt?: string | null;
}

export interface WebhookDeliveryItem {
  id: string;
  endpointId: string;
  eventId: string;
  status: "PENDING" | "SUCCESS" | "FAILED";
  attempt: number;
  httpStatus?: number | null;
  responseBody?: string | null;
  errorMessage?: string | null;
  durationMs?: number | null;
  deliveredAt?: string | null;
  createdAt: string;
  endpoint?: { url: string };
  event?: { eventType: string; correlationId: string };
}

export interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  rateLimit: number;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  action: string;
  resource: string;
  resourceId?: string | null;
  correlationId: string;
  details?: Record<string, unknown> | null;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  channel: "EMAIL" | "WEBHOOK" | "HTTP" | "WHATSAPP";
  recipient: string;
  subject?: string | null;
  status: "QUEUED" | "SENT" | "FAILED";
  errorMessage?: string | null;
  correlationId: string;
  sentAt?: string | null;
  createdAt: string;
}

export interface ProjectMetricsResponse {
  summary: {
    totalProcessed: number;
    waiting: number;
    active: number;
    completed: number;
    failed: number;
    retries: number;
    dlqCount: number;
    successRate: number;
    failureRate: number;
    avgLatencyMs: number;
    p50LatencyMs: number;
    p95LatencyMs: number;
    p99LatencyMs: number;
    throughputPerMin: number;
  };
  timeSeries: Array<{
    label: string;
    completed: number;
    failed: number;
    received: number;
  }>;
  queueHealth: Array<{
    id: string;
    name: string;
    slug: string;
    status: string;
    waiting: number;
    active: number;
    completed: number;
    failed: number;
    successRate: number;
    health: string;
  }>;
  recentActivity: AuditLogItem[];
  timestamp: string;
}

export interface HealthResponse {
  status: string;
  service: string;
  timestamp: string;
  dependencies: {
    postgres: string;
    redis: string;
  };
}

export const api = {
  health: () => request<HealthResponse>("/health"),

  // Auth
  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: AuthUser }>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  register: (payload: { name: string; email: string; password: string; organizationName?: string }) =>
    request<{ token: string; user: AuthUser }>("/api/v1/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  forgotPassword: (email: string) =>
    request<{ message: string }>("/api/v1/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  logout: () => request<{ ok: boolean }>("/api/v1/auth/logout", { method: "POST" }),
  me: () =>
    request<{
      user: AuthUser;
      organizations: OrganizationItem[];
    }>("/api/v1/auth/me"),

  // Orgs & Projects
  listProjects: () => request<{ projects: ProjectItem[] }>("/api/v1/projects"),
  createProject: (payload: { organizationId: string; name: string; slug: string; description?: string }) =>
    request<{ project: ProjectItem }>("/api/v1/projects", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Queues
  listQueues: (projectId: string, q?: string) =>
    request<{ queues: QueueItem[] }>(
      `/api/v1/projects/${projectId}/queues${q ? `?q=${encodeURIComponent(q)}` : ""}`
    ),
  createQueue: (
    projectId: string,
    payload: {
      name: string;
      slug: string;
      description?: string;
      concurrency: number;
      retryPolicy: {
        maxAttempts: number;
        initialDelayMs: number;
        multiplier: number;
        maxDelayMs: number;
      };
    }
  ) =>
    request<{ queue: QueueItem }>(`/api/v1/projects/${projectId}/queues`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  pauseQueue: (projectId: string, queueId: string) =>
    request<{ queue: QueueItem }>(`/api/v1/projects/${projectId}/queues/${queueId}/pause`, {
      method: "POST",
    }),
  resumeQueue: (projectId: string, queueId: string) =>
    request<{ queue: QueueItem }>(`/api/v1/projects/${projectId}/queues/${queueId}/resume`, {
      method: "POST",
    }),
  cleanQueue: (projectId: string, queueId: string) =>
    request<{ cleaned: number }>(`/api/v1/projects/${projectId}/queues/${queueId}/clean`, {
      method: "POST",
    }),

  // Jobs
  listJobs: (projectId: string, params?: { status?: string; q?: string; queueId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status && params.status !== "ALL") qs.set("status", params.status);
    if (params?.q) qs.set("q", params.q);
    if (params?.queueId) qs.set("queueId", params.queueId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ items: JobItem[]; total: number; page: number; pageSize: number }>(
      `/api/v1/projects/${projectId}/jobs${suffix}`
    );
  },
  getJob: (projectId: string, jobId: string) =>
    request<{ job: JobItem }>(`/api/v1/projects/${projectId}/jobs/${jobId}`),
  createJob: (
    projectId: string,
    payload: {
      queueId: string;
      name: string;
      payload: Record<string, unknown>;
      priority: number;
      delayMs: number;
      idempotencyKey?: string;
    }
  ) =>
    request<{ job: JobItem; idempotentReplay?: boolean }>(`/api/v1/projects/${projectId}/jobs`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  retryJob: (projectId: string, jobId: string) =>
    request<{ job: JobItem }>(`/api/v1/projects/${projectId}/jobs/${jobId}/retry`, {
      method: "POST",
    }),
  cancelJob: (projectId: string, jobId: string) =>
    request<{ job: JobItem }>(`/api/v1/projects/${projectId}/jobs/${jobId}/cancel`, {
      method: "POST",
    }),

  // DLQ
  listDlq: (projectId: string) =>
    request<{
      items: DlqItem[];
      summary: { total: number; recent24h: number; topReason: string; queuesAffected: number };
    }>(`/api/v1/projects/${projectId}/dlq`),
  reprocessDlqItem: (projectId: string, dlqId: string) =>
    request<{ job: JobItem }>(`/api/v1/projects/${projectId}/dlq/${dlqId}/reprocess`, {
      method: "POST",
    }),
  reprocessDlqBatch: (projectId: string) =>
    request<{ reprocessed: number }>(`/api/v1/projects/${projectId}/dlq/reprocess-batch`, {
      method: "POST",
    }),
  clearDlq: (projectId: string) =>
    request<{ deleted: number }>(`/api/v1/projects/${projectId}/dlq`, {
      method: "DELETE",
    }),

  // Webhooks
  listWebhooks: (projectId: string) =>
    request<{ endpoints: WebhookEndpointItem[] }>(`/api/v1/projects/${projectId}/webhooks`),
  createWebhook: (
    projectId: string,
    payload: { url: string; description?: string; events: string[]; timeoutMs: number }
  ) =>
    request<{ endpoint: WebhookEndpointItem; signingSecret: string; warning?: string }>(
      `/api/v1/projects/${projectId}/webhooks`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  rotateWebhookSecret: (projectId: string, endpointId: string) =>
    request<{ ok: boolean; signingSecret: string; warning?: string }>(
      `/api/v1/projects/${projectId}/webhooks/${endpointId}/rotate-secret`,
      { method: "POST" }
    ),
  deleteWebhook: (projectId: string, endpointId: string) =>
    request<{ ok: boolean }>(`/api/v1/projects/${projectId}/webhooks/${endpointId}`, {
      method: "DELETE",
    }),
  dispatchWebhookEvent: (
    projectId: string,
    payload: { eventType: string; payload: Record<string, unknown> }
  ) =>
    request<{ scheduledDeliveries: number }>(`/api/v1/projects/${projectId}/webhooks/events`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listWebhookDeliveries: (projectId: string) =>
    request<{ deliveries: WebhookDeliveryItem[] }>(
      `/api/v1/projects/${projectId}/webhooks/deliveries`
    ),

  // API Keys
  listApiKeys: (projectId: string) =>
    request<{ apiKeys: ApiKeyItem[] }>(`/api/v1/projects/${projectId}/api-keys`),
  createApiKey: (
    projectId: string,
    payload: { name: string; scopes: string[]; rateLimit: number }
  ) =>
    request<{ apiKey: ApiKeyItem; rawKey: string }>(`/api/v1/projects/${projectId}/api-keys`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  revokeApiKey: (projectId: string, keyId: string) =>
    request<{ ok: boolean }>(`/api/v1/projects/${projectId}/api-keys/${keyId}/revoke`, {
      method: "POST",
    }),

  // Notifications
  listNotifications: (projectId: string) =>
    request<{ notifications: NotificationItem[] }>(`/api/v1/projects/${projectId}/notifications`),
  createNotification: (
    projectId: string,
    payload: {
      channel: "EMAIL" | "WEBHOOK" | "HTTP" | "WHATSAPP";
      recipient: string;
      subject?: string;
      payload: Record<string, unknown>;
    }
  ) =>
    request<{ notification: NotificationItem }>(`/api/v1/projects/${projectId}/notifications`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Metrics & Logs
  getMetrics: (projectId: string) =>
    request<ProjectMetricsResponse>(`/api/v1/projects/${projectId}/metrics`),
  listLogs: (
    projectId: string,
    params?: { jobId?: string; queueId?: string; action?: string; from?: string; to?: string }
  ) => {
    const qs = new URLSearchParams();
    if (params?.jobId) qs.set("jobId", params.jobId);
    if (params?.queueId) qs.set("queueId", params.queueId);
    if (params?.action) qs.set("action", params.action);
    if (params?.from) qs.set("from", params.from);
    if (params?.to) qs.set("to", params.to);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ logs: AuditLogItem[] }>(`/api/v1/projects/${projectId}/logs${suffix}`);
  },
};

export function subscribeProjectStream(
  projectId: string,
  onMetrics: (data: ProjectMetricsResponse) => void,
  onStateChange: (connected: boolean) => void
): () => void {
  const token = getStoredToken();
  if (!token) return () => {};

  let controller = new AbortController();
  let active = true;
  let retryAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleReconnect = () => {
    if (!active) return;
    retryAttempt += 1;
    const delayMs = Math.min(30_000, 3000 * 2 ** (retryAttempt - 1));
    reconnectTimer = setTimeout(() => {
      if (active) {
        controller = new AbortController();
        void connect();
      }
    }, delayMs);
  };

  const connect = async () => {
    try {
      const response = await fetch(`${API_BASE}/api/v1/projects/${projectId}/stream`, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "text/event-stream",
        },
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        onStateChange(false);
        if (response.status !== 401 && response.status !== 403) {
          scheduleReconnect();
        }
        return;
      }

      retryAttempt = 0;
      onStateChange(true);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (active) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const chunk of events) {
          const lines = chunk.split("\n");
          const eventLine = lines.find((line) => line.startsWith("event:"));
          const eventName = eventLine ? eventLine.slice(6).trim() : "message";
          if (eventName === "unauthorized") {
            active = false;
            onStateChange(false);
            controller.abort();
            return;
          }
          const dataLine = lines.find((line) => line.startsWith("data:"));
          if (dataLine && eventName === "metrics") {
            try {
              const parsed = JSON.parse(dataLine.slice(5).trim()) as ProjectMetricsResponse;
              onMetrics(parsed);
            } catch {
              // ignora frame malformado
            }
          }
        }
      }

      onStateChange(false);
      scheduleReconnect();
    } catch {
      onStateChange(false);
      scheduleReconnect();
    }
  };

  void connect();
  return () => {
    active = false;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    controller.abort();
  };
}
