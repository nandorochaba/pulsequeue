import { z } from "zod";

export const backoffPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(20).default(5),
  initialDelayMs: z.number().int().min(100).max(300_000).default(2000),
  multiplier: z.number().min(1).max(10).default(2),
  maxDelayMs: z.number().int().min(1000).max(3_600_000).default(60_000),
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

export const enqueueJobSchema = z.object({
  queueId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  payload: z.record(z.unknown()),
  priority: z.number().int().min(1).max(100).default(10),
  delayMs: z.number().int().min(0).max(2_592_000_000).default(0),
  idempotencyKey: z.string().trim().min(4).max(160).optional(),
  correlationId: z.string().trim().min(4).max(120).optional(),
});
