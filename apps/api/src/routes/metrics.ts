import type { ServerEnv } from "@pulsequeue/config";
import { prisma } from "@pulsequeue/database";
import { computeLatencyStats } from "@pulsequeue/shared";
import type { FastifyInstance } from "fastify";
import {
  assertProjectAccess,
  assertUuidParam,
  createAuthMiddleware,
  verifyActiveStreamAccess,
} from "../lib/auth.js";

const MAX_SSE_PER_IDENTITY = 3;
const MAX_SSE_DURATION_MS = 30 * 60_000;
const activeSseConnections = new Map<string, number>();

async function buildProjectMetrics(projectId: string) {
  const [jobs, dlqCount, queues, recentActivity] = await Promise.all([
    prisma.job.findMany({
      where: { queue: { projectId, deletedAt: null } },
      select: {
        id: true,
        queueId: true,
        status: true,
        attempts: true,
        durationMs: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
      take: 2000,
    }),
    prisma.deadLetterJob.count({ where: { queue: { projectId } } }),
    prisma.queue.findMany({
      where: { projectId, deletedAt: null },
      select: { id: true, name: true, slug: true, status: true, concurrency: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.auditLog.findMany({
      where: { projectId },
      orderBy: { createdAt: "desc" },
      take: 15,
    }),
  ]);

  let waiting = 0;
  let active = 0;
  let completed = 0;
  let failed = 0;
  let retries = 0;
  const durations: number[] = [];

  for (const job of jobs) {
    if (job.status === "WAITING" || job.status === "DELAYED" || job.status === "WAITING_RETRY") {
      waiting += 1;
    } else if (job.status === "ACTIVE") {
      active += 1;
    } else if (job.status === "COMPLETED") {
      completed += 1;
    } else if (job.status === "FAILED" || job.status === "CANCELLED") {
      failed += 1;
    }
    if (job.attempts > 1) retries += job.attempts - 1;
    if (typeof job.durationMs === "number" && job.durationMs >= 0) {
      durations.push(job.durationMs);
    }
  }

  const finished = completed + failed;
  const successRate = finished > 0 ? Number(((completed / finished) * 100).toFixed(1)) : 100;
  const failureRate = finished > 0 ? Number(((failed / finished) * 100).toFixed(1)) : 0;
  const latency = computeLatencyStats(durations);

  const buckets = new Map<string, { label: string; completed: number; failed: number; received: number }>();
  for (let h = 0; h < 24; h += 4) {
    const label = `${String(h).padStart(2, "0")}:00`;
    buckets.set(label, { label, completed: 0, failed: 0, received: 0 });
  }
  for (const job of jobs) {
    const hourBlock = Math.floor(job.createdAt.getHours() / 4) * 4;
    const label = `${String(hourBlock).padStart(2, "0")}:00`;
    const b = buckets.get(label);
    if (b) {
      b.received += 1;
      if (job.status === "COMPLETED") b.completed += 1;
      if (job.status === "FAILED" || job.status === "CANCELLED") b.failed += 1;
    }
  }

  const queueHealth = queues.map((q) => {
    const qJobs = jobs.filter((j) => j.queueId === q.id);
    const qWait = qJobs.filter((j) => j.status === "WAITING" || j.status === "WAITING_RETRY").length;
    const qAct = qJobs.filter((j) => j.status === "ACTIVE").length;
    const qComp = qJobs.filter((j) => j.status === "COMPLETED").length;
    const qFail = qJobs.filter((j) => j.status === "FAILED" || j.status === "CANCELLED").length;
    const qFin = qComp + qFail;
    const qRate = qFin > 0 ? Number(((qComp / qFin) * 100).toFixed(1)) : 100;
    return {
      id: q.id,
      name: q.name,
      slug: q.slug,
      status: q.status,
      waiting: qWait,
      active: qAct,
      completed: qComp,
      failed: qFail,
      successRate: qRate,
      health: qRate >= 98 && q.status === "ACTIVE" ? "Saudável" : "Atenção",
    };
  });

  const lastHour = Date.now() - 3600 * 1000;
  const jobsLastHour = jobs.filter((j) => j.createdAt.getTime() >= lastHour).length;
  const throughputPerMin = Number((jobsLastHour / 60).toFixed(2));

  return {
    summary: {
      totalProcessed: completed + failed,
      waiting,
      active,
      completed,
      failed,
      retries,
      dlqCount,
      successRate,
      failureRate,
      avgLatencyMs: latency.avgMs,
      p50LatencyMs: latency.p50Ms,
      p95LatencyMs: latency.p95Ms,
      p99LatencyMs: latency.p99Ms,
      throughputPerMin,
    },
    timeSeries: [...buckets.values()],
    queueHealth,
    recentActivity,
    timestamp: new Date().toISOString(),
  };
}

export async function registerMetricsAndLogsRoutes(
  app: FastifyInstance,
  env: ServerEnv
): Promise<void> {
  const authenticate = createAuthMiddleware(env);

  app.get<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/metrics",
    { preHandler: [authenticate], schema: { tags: ["Health"], summary: "Métricas operacionais, percentis de latência e saúde das filas" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "queues:read",
      });
      if (!ctx) return;
      return buildProjectMetrics(ctx.projectId);
    }
  );

  app.get<{
    Params: { projectId: string };
    Querystring: { jobId?: string; queueId?: string; action?: string; from?: string; to?: string };
  }>(
    "/api/v1/projects/:projectId/logs",
    { preHandler: [authenticate], schema: { tags: ["Health"], summary: "Consulta logs estruturados por job, fila, ação e período" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "queues:read",
      });
      if (!ctx) return;

      if (request.query.jobId && !assertUuidParam(reply, request.query.jobId, "jobId")) return;
      if (request.query.queueId && !assertUuidParam(reply, request.query.queueId, "queueId")) return;

      const fromDate = request.query.from ? new Date(request.query.from) : undefined;
      const toDate = request.query.to ? new Date(request.query.to) : undefined;

      const logs = await prisma.auditLog.findMany({
        where: {
          projectId: ctx.projectId,
          ...(request.query.jobId && request.query.queueId
            ? { resourceId: { in: [request.query.jobId, request.query.queueId] } }
            : request.query.jobId
              ? { resourceId: request.query.jobId }
              : request.query.queueId
                ? { resourceId: request.query.queueId }
                : {}),
          ...(request.query.action ? { action: { contains: request.query.action, mode: "insensitive" } } : {}),
          ...(fromDate || toDate
            ? {
                createdAt: {
                  ...(fromDate && !Number.isNaN(fromDate.getTime()) ? { gte: fromDate } : {}),
                  ...(toDate && !Number.isNaN(toDate.getTime()) ? { lte: toDate } : {}),
                },
              }
            : {}),
        },
        include: { actor: { select: { name: true, email: true } } },
        orderBy: { createdAt: "desc" },
        take: 100,
      });

      return { logs };
    }
  );

  app.get<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/stream",
    { preHandler: [authenticate], schema: { tags: ["Health"], summary: "Stream em tempo real via Server-Sent Events (SSE)" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "queues:read",
      });
      if (!ctx) return;

      const auth = request.auth!;
      const identityKey = auth.kind === "user" ? `u:${auth.userId}` : `k:${auth.apiKeyId}`;
      const currentCount = activeSseConnections.get(identityKey) ?? 0;
      if (currentCount >= MAX_SSE_PER_IDENTITY) {
        return reply.status(429).send({
          error: "Limite de conexões SSE simultâneas atingido para esta credencial.",
        });
      }
      activeSseConnections.set(identityKey, currentCount + 1);

      const allowedOrigins = env.CORS_ORIGIN.split(",").map((item) => item.trim());
      const reqOrigin = request.headers.origin;
      const sseHeaders: Record<string, string> = {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      };
      if (typeof reqOrigin === "string" && allowedOrigins.includes(reqOrigin)) {
        sseHeaders["Access-Control-Allow-Origin"] = reqOrigin;
        sseHeaders["Access-Control-Allow-Credentials"] = "true";
        sseHeaders["Vary"] = "Origin";
      }

      reply.hijack();
      reply.raw.writeHead(200, sseHeaders);

      let closed = false;
      const startedAt = Date.now();
      let timer: ReturnType<typeof setInterval> | null = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (timer) {
          clearInterval(timer);
          timer = null;
        }
        const remaining = (activeSseConnections.get(identityKey) ?? 1) - 1;
        if (remaining <= 0) activeSseConnections.delete(identityKey);
        else activeSseConnections.set(identityKey, remaining);
      };

      const sendSnapshot = async () => {
        if (closed) return;

        // Revalida sessão, revogação, permissão e tempo máximo da conexão (PQ-AUD-06)
        if (Date.now() - startedAt >= MAX_SSE_DURATION_MS) {
          reply.raw.write(`event: close\ndata: {"reason":"max_duration_reached"}\n\n`);
          cleanup();
          reply.raw.end();
          return;
        }

        const stillAuthorized = await verifyActiveStreamAccess(auth, ctx.projectId, env).catch(() => false);
        if (!stillAuthorized) {
          reply.raw.write(`event: unauthorized\ndata: {"reason":"session_revoked_or_expired"}\n\n`);
          cleanup();
          reply.raw.end();
          return;
        }

        try {
          const snapshot = await buildProjectMetrics(ctx.projectId);
          if (!closed) {
            reply.raw.write(`event: metrics\ndata: ${JSON.stringify(snapshot)}\n\n`);
          }
        } catch {
          if (!closed) {
            reply.raw.write(`event: error\ndata: {"message":"erro ao coletar métricas"}\n\n`);
          }
        }
      };

      await sendSnapshot();
      if (!closed) {
        timer = setInterval(() => void sendSnapshot(), 5000);
      }

      request.raw.on("close", cleanup);

      return reply;
    }
  );
}
