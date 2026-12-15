import { z } from "zod";

const serverEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z
    .string()
    .min(1)
    .default("postgresql://pulsequeue:pulsequeue@localhost:5432/pulsequeue?schema=public"),
  REDIS_HOST: z.string().min(1).default("localhost"),
  REDIS_PORT: z.coerce.number().int().positive().default(6379),
  REDIS_PASSWORD: z.string().optional().default(""),
  API_PORT: z.coerce.number().int().positive().default(3333),
  API_HOST: z.string().min(1).default("0.0.0.0"),
  CORS_ORIGIN: z.string().min(1).default("http://localhost:5173"),
  JWT_SECRET: z
    .string()
    .min(16)
    .default("dev-only-jwt-secret-change-in-production"),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function loadServerEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  return serverEnvSchema.parse(source);
}
