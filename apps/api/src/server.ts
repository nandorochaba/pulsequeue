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

export async function buildApiServer(env: ServerEnv = loadServerEnv()): Promise<FastifyInstance> {
  const app = Fastify({
    logger: false,
    bodyLimit: 131_072, // 128 KB max JSON body
    requestIdHeader: "x-correlation-id",
    genReqId: (req) => sanitizeCorrelationId(req.headers["x-correlation-id"]),
  });

  const queueManager = new QueueManager(env);

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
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
  });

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

  app.setErrorHandler((error, request, reply) => {
    const statusCode =
      typeof (error as { statusCode?: number }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : 500;

    logger.error("HTTP request error", {
      correlationId: request.id,
      meta: {
        method: request.method,
        path: request.url.split("?")[0],
        statusCode,
        errorName: error.name,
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
      error: error.message || "Requisição inválida.",
      code: (error as { code?: string }).code ?? "BAD_REQUEST",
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

  app.addHook("onClose", async () => {
    setAuthRedisClient(null);
    if (authRedis) {
      authRedis.disconnect();
    }
    await queueManager.close();
  });

  app.get(
    "/health",
    {
      schema: {
        tags: ["Health"],
        summary: "Verifica saúde da API, PostgreSQL e Redis",
      },
    },
    async () => {
      let postgresStatus: "up" | "down" = "down";
      let redisStatus: "up" | "down" = "down";

      try {
        await prisma.$queryRaw`SELECT 1`;
        postgresStatus = "up";
      } catch {
        postgresStatus = "down";
      }

      const redis = new Redis({
        host: env.REDIS_HOST,
        port: env.REDIS_PORT,
        password: env.REDIS_PASSWORD || undefined,
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 1500,
      });

      try {
        await redis.connect();
        const pong = await redis.ping();
        if (pong === "PONG") {
          redisStatus = "up";
        }
      } catch {
        redisStatus = "down";
      } finally {
        redis.disconnect();
      }

      return {
        service: "pulsequeue-api",
        status: postgresStatus === "up" && redisStatus === "up" ? "ok" : "degraded",
        timestamp: new Date().toISOString(),
        dependencies: {
          postgres: postgresStatus,
          redis: redisStatus,
        },
      };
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
