import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { loadServerEnv, type ServerEnv } from "@pulsequeue/config";
import { prisma } from "@pulsequeue/database";
import { createLogger, sanitizeCorrelationId } from "@pulsequeue/shared";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { setAuthRedisClient } from "./lib/auth.js";
import { QueueManager } from "./lib/queue-manager.js";
import { registerApiKeyRoutes } from "./routes/api-keys.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerDlqRoutes } from "./routes/dlq.js";
import { registerJobRoutes } from "./routes/jobs.js";
import { registerMetricsAndLogsRoutes } from "./routes/metrics.js";
import { registerNotificationRoutes } from "./routes/notifications.js";
import { registerOrganizationAndProjectRoutes } from "./routes/organizations.js";
import { registerQueueRoutes } from "./routes/queues.js";
import { registerWebhookRoutes } from "./routes/webhooks.js";

const logger = createLogger("api");

const HEALTH_CACHE_TTL_MS = 3000;

export async function buildApiServer(env: ServerEnv = loadServerEnv()): Promise<FastifyInstance> {
  const enableSwagger = env.ENABLE_SWAGGER ?? env.NODE_ENV !== "production";

  const app = Fastify({
    logger: false,
    trustProxy: env.TRUST_PROXY,
    bodyLimit: 131_072, // 128 KB max JSON body
    requestIdHeader: "x-correlation-id",
    genReqId: (req) => sanitizeCorrelationId(req.headers["x-correlation-id"]),
  });

  const queueManager = new QueueManager(env);

  let authRedis: Redis | null = null;
  if (env.NODE_ENV !== "test") {
    authRedis = new Redis({
      host: env.REDIS_HOST,
      port: env.REDIS_PORT,
      password: env.REDIS_PASSWORD || undefined,
      maxRetriesPerRequest: 1,
      enableReadyCheck: true,
    });
    authRedis.on("error", () => {});
    setAuthRedisClient(authRedis);
  }

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: enableSwagger ? ["'self'", "'unsafe-inline'"] : ["'self'"],
        styleSrc: enableSwagger ? ["'self'", "'unsafe-inline'"] : ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: "cross-origin" },
  });

  await app.register(cors, {
    origin: env.CORS_ORIGIN.split(",").map((item) => item.trim()),
    credentials: true,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-API-Key", "X-Correlation-Id", "Idempotency-Key"],
  });

  await app.register(rateLimit, {
    max: 120,
    timeWindow: "1 minute",
    ...(authRedis ? { redis: authRedis, skipOnError: true } : {}),
  });

  if (enableSwagger) {
    await app.register(swagger, {
      openapi: {
        info: {
          title: "PulseQueue API",
          description:
            "API REST para gerenciamento de filas BullMQ, processamento assíncrono, DLQ, idempotência, webhooks HMAC-SHA256 e notificações.",
          version: "1.0.0",
        },
        tags: [
          { name: "Health", description: "Monitoramento, métricas e SSE" },
          { name: "Auth", description: "Autenticação, organizações, projetos e API Keys" },
          { name: "Queues", description: "Gerenciamento de filas BullMQ" },
          { name: "Jobs", description: "Enfileiramento, inspeção, DLQ e notificações" },
          { name: "Webhooks", description: "Endpoints, eventos e entregas assinadas com HMAC-SHA256" },
        ],
      },
    });

    await app.register(swaggerUi, {
      routePrefix: "/docs",
    });
  }

  app.setErrorHandler((error, request, reply) => {
    const errRecord = (error && typeof error === "object" ? error : {}) as {
      statusCode?: number;
      name?: string;
      message?: string;
      code?: string;
    };
    const statusCode =
      typeof errRecord.statusCode === "number" ? errRecord.statusCode : 500;

    logger.error("HTTP request error", {
      correlationId: request.id,
      meta: {
        method: request.method,
        path: request.url.split("?")[0],
        statusCode,
        errorName: errRecord.name ?? "Error",
      },
    });

    if (statusCode >= 500) {
      return reply.status(500).send({
        error: "Erro interno ao processar a requisição.",
        code: "INTERNAL_ERROR",
        correlationId: request.id,
      });
    }

    return reply.status(statusCode).send({
      error: errRecord.message || "Requisição inválida.",
      code: errRecord.code ?? "BAD_REQUEST",
      correlationId: request.id,
    });
  });

  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-correlation-id", request.id);
  });

  app.addHook("onResponse", async (request, reply) => {
    const safePath = request.url.split("?")[0] ?? request.url;
    logger.info("HTTP request completed", {
      correlationId: request.id,
      meta: {
        method: request.method,
        path: safePath,
        statusCode: reply.statusCode,
      },
    });
  });

  app.addHook("onClose", async () => {
    setAuthRedisClient(null);
    if (authRedis) {
      authRedis.disconnect();
    }
    await queueManager.close();
  });

  let cachedHealth: {
    expiresAt: number;
    payload: {
      service: string;
      status: "ok" | "degraded";
      timestamp: string;
      dependencies: { postgres: "up" | "down"; redis: "up" | "down" };
    };
  } | null = null;

  app.get(
    "/health",
    {
      schema: {
        tags: ["Health"],
        summary: "Verifica saúde da API, PostgreSQL e Redis",
      },
    },
    async () => {
      const now = Date.now();
      if (env.NODE_ENV !== "test" && cachedHealth && cachedHealth.expiresAt > now) {
        return cachedHealth.payload;
      }

      let postgresStatus: "up" | "down" = "down";
      let redisStatus: "up" | "down" = "down";

      try {
        await prisma.$queryRaw`SELECT 1`;
        postgresStatus = "up";
      } catch {
        postgresStatus = "down";
      }

      if (authRedis) {
        try {
          const pong = await authRedis.ping();
          if (pong === "PONG") {
            redisStatus = "up";
          }
        } catch {
          redisStatus = "down";
        }
      } else {
        redisStatus = "down";
      }

      const payload = {
        service: "pulsequeue-api",
        status: postgresStatus === "up" && redisStatus === "up" ? ("ok" as const) : ("degraded" as const),
        timestamp: new Date().toISOString(),
        dependencies: {
          postgres: postgresStatus,
          redis: redisStatus,
        },
      };

      if (env.NODE_ENV !== "test") {
        cachedHealth = { expiresAt: now + HEALTH_CACHE_TTL_MS, payload };
      }

      return payload;
    }
  );

  app.get("/api/v1/info", async () => ({
    name: "PulseQueue",
    version: "1.0.0",
    environment: env.NODE_ENV,
  }));

  await registerAuthRoutes(app, env);
  await registerOrganizationAndProjectRoutes(app, env);
  await registerApiKeyRoutes(app, env);
  await registerQueueRoutes(app, env, queueManager);
  await registerJobRoutes(app, env, queueManager);
  await registerDlqRoutes(app, env, queueManager);
  await registerWebhookRoutes(app, env, queueManager);
  await registerNotificationRoutes(app, env, queueManager);
  await registerMetricsAndLogsRoutes(app, env);

  return app;
}
