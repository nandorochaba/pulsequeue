import { z } from "zod";

export const backoffPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(20).default(5),
  initialDelayMs: z.number().int().min(100).max(300_000).default(2000),
  multiplier: z.number().min(1).max(10).default(2),
  maxDelayMs: z.number().int().min(1000).max(3_600_000).default(60_000),
});

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(160).transform((v) => v.toLowerCase()),
  password: z.string().min(8, "A senha deve ter pelo menos 8 caracteres.").max(128),
  organizationName: z.string().trim().min(2).max(100).optional(),
});

export const loginSchema = z.object({
  email: z.string().trim().email().transform((v) => v.toLowerCase()),
  password: z.string().min(1, "Informe sua senha."),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().email().transform((v) => v.toLowerCase()),
});

export const createOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, "Use apenas letras minúsculas, números e hífens."),
});

export const createProjectSchema = z.object({
  organizationId: z.string().uuid(),
  name: z.string().trim().min(2).max(100),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, "Use apenas letras minúsculas, números e hífens."),
  description: z.string().trim().max(280).optional(),
});

export const createApiKeySchema = z.object({
  name: z.string().trim().min(2).max(80),
  scopes: z
    .array(
      z.enum([
        "queues:read",
        "queues:write",
        "jobs:read",
        "jobs:write",
        "webhooks:read",
        "webhooks:write",
        "notifications:write",
        "dlq:manage",
      ])
    )
    .min(1)
    .default(["queues:read", "jobs:read", "jobs:write"]),
  rateLimit: z.number().int().min(10).max(10_000).default(120),
});

export const createQueueSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().trim().min(2).max(80),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, "Use apenas letras minúsculas, números e hífens."),
  description: z.string().trim().max(240).optional(),
  concurrency: z.number().int().min(1).max(100).default(5),
  retryPolicy: backoffPolicySchema.default({}),
});

export const updateQueueSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().max(240).optional(),
  concurrency: z.number().int().min(1).max(100).optional(),
  status: z.enum(["ACTIVE", "PAUSED"]).optional(),
  retryPolicy: backoffPolicySchema.partial().optional(),
});

export const enqueueJobSchema = z.object({
  queueId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  payload: z.record(z.unknown()),
  priority: z.number().int().min(1).max(100).default(10),
  delayMs: z.number().int().min(0).max(2_592_000_000).default(0),
  idempotencyKey: z.string().trim().min(4).max(160).optional(),
  correlationId: z.string().trim().min(4).max(120).optional(),
});

export const createWebhookEndpointSchema = z.object({
  url: z
    .string()
    .trim()
    .url("Informe uma URL HTTP/HTTPS válida.")
    .refine((u) => u.startsWith("https://") || u.startsWith("http://"), "Apenas HTTP/HTTPS."),
  description: z.string().trim().max(200).optional(),
  events: z.array(z.string().trim().min(2).max(80)).min(1, "Selecione pelo menos um evento."),
  timeoutMs: z.number().int().min(1000).max(30_000).default(5000),
});

export const dispatchWebhookEventSchema = z.object({
  eventType: z.string().trim().min(2).max(80),
  payload: z.record(z.unknown()),
});

export const createNotificationSchema = z.object({
  channel: z.enum(["EMAIL", "WEBHOOK", "WHATSAPP", "HTTP"]),
  recipient: z.string().trim().min(3).max(240),
  subject: z.string().trim().max(160).optional(),
  payload: z.record(z.unknown()),
});
