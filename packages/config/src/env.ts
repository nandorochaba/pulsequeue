import { z } from "zod";

const DEV_JWT_SECRET = "dev-only-jwt-secret-change-in-production";

const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    DATABASE_URL: z
      .string()
      .min(1)
      .default("postgresql://pulsequeue:pulsequeue@localhost:5432/pulsequeue?schema=public"),
    REDIS_URL: z.string().optional().default(""),
    REDIS_HOST: z.string().min(1).default("localhost"),
    REDIS_PORT: z.coerce.number().int().positive().default(6379),
    REDIS_PASSWORD: z.string().optional().default(""),
    API_PORT: z.coerce.number().int().positive().default(3333),
    API_HOST: z.string().min(1).default("0.0.0.0"),
    CORS_ORIGIN: z.string().min(1).default("http://localhost:5173"),
    JWT_SECRET: z.string().min(16).default(DEV_JWT_SECRET),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
  })
  .superRefine((data, ctx) => {
    if (
      data.NODE_ENV === "production" &&
      (data.JWT_SECRET === DEV_JWT_SECRET || data.JWT_SECRET.length < 32)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["JWT_SECRET"],
        message:
          "Em produção (NODE_ENV=production), JWT_SECRET é obrigatório, não pode usar o valor padrão de desenvolvimento e deve ter pelo menos 32 caracteres.",
      });
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function loadServerEnv(source: NodeJS.ProcessEnv = process.env): ServerEnv {
  const normalized: NodeJS.ProcessEnv = { ...source };

  if (!normalized.API_PORT && normalized.PORT) {
    normalized.API_PORT = normalized.PORT;
  }

  if (normalized.REDIS_URL) {
    try {
      const parsed = new URL(normalized.REDIS_URL);
      if (!normalized.REDIS_HOST && parsed.hostname) {
        normalized.REDIS_HOST = parsed.hostname;
      }
      if (!normalized.REDIS_PORT && parsed.port) {
        normalized.REDIS_PORT = parsed.port;
      }
      if (!normalized.REDIS_PASSWORD && parsed.password) {
        normalized.REDIS_PASSWORD = decodeURIComponent(parsed.password);
      }
    } catch {
      // Fallback para REDIS_HOST / REDIS_PORT padrão
    }
  }

  return serverEnvSchema.parse(normalized);
}
