import type { ServerEnv } from "@pulsequeue/config";
import { prisma, type JobStatus, type Prisma } from "@pulsequeue/database";
import { enqueueJobSchema } from "@pulsequeue/shared";
import type { FastifyInstance } from "fastify";
import { assertProjectAccess, assertUuidParam, createAuthMiddleware } from "../lib/auth.js";
import type { QueueManager } from "../lib/queue-manager.js";
import { writeAuditLog } from "../services/audit.js";
import { executeIdempotent } from "../services/idempotency.js";

const VALID_STATUSES: JobStatus[] = [
  "WAITING",
  "ACTIVE",
  "COMPLETED",
  "FAILED",
  "DELAYED",
  "WAITING_RETRY",
  "CANCELLED",
];

export async function registerJobRoutes(
  app: FastifyInstance,
  env: ServerEnv,
  queueManager: QueueManager
): Promise<void> {
  const authenticate = createAuthMiddleware(env);

  app.get<{
    Params: { projectId: string };
    Querystring: { queueId?: string; status?: string; q?: string; page?: string; pageSize?: string };
  }>(
    "/api/v1/projects/:projectId/jobs",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Lista jobs com filtros e paginação" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "jobs:read",
      });
      if (!ctx) return;

      if (request.query.queueId && !assertUuidParam(reply, request.query.queueId, "queueId")) return;

      const page = Math.max(1, Number(request.query.page ?? 1) || 1);
      const pageSize = Math.min(50, Math.max(5, Number(request.query.pageSize ?? 20) || 20));
      const statusFilter = VALID_STATUSES.includes(request.query.status as JobStatus)
        ? (request.query.status as JobStatus)
        : undefined;

      const where: Prisma.JobWhereInput = {
        queue: { projectId: ctx.projectId, deletedAt: null },
        ...(request.query.queueId ? { queueId: request.query.queueId } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(request.query.q
          ? {
              OR: [
                { name: { contains: request.query.q, mode: "insensitive" } },
                { correlationId: { contains: request.query.q, mode: "insensitive" } },
                { idempotencyKey: { contains: request.query.q, mode: "insensitive" } },
              ],
            }
          : {}),
      };

      const [items, total] = await Promise.all([
        prisma.job.findMany({
          where,
          include: { queue: { select: { id: true, name: true, slug: true } } },
          orderBy: { createdAt: "desc" },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.job.count({ where }),
      ]);

      return { items, total, page, pageSize };
    }
  );

  app.post<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/jobs",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Enfileira nova tarefa assíncrona com suporte a idempotência" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "jobs:write",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;

      const headerIdem = request.headers["idempotency-key"];
      const parsed = enqueueJobSchema.safeParse({
        ...(typeof request.body === "object" && request.body ? request.body : {}),
        ...(typeof headerIdem === "string" && headerIdem.trim() ? { idempotencyKey: headerIdem.trim() } : {}),
      });

      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Payload inválido." });
      }

      const queue = await prisma.queue.findFirst({
        where: { id: parsed.data.queueId, projectId: ctx.projectId, deletedAt: null },
      });

      if (!queue) {
        return reply.status(404).send({ error: "Fila não encontrada neste projeto." });
      }

      const correlationId = parsed.data.correlationId ?? request.id;

      const { replayed, data: job } = await executeIdempotent({
        projectId: ctx.projectId,
        scope: `job:${queue.id}`,
        key: parsed.data.idempotencyKey,
        handler: async (tx) => {
          return tx.job.create({
            data: {
              queueId: queue.id,
              name: parsed.data.name,
              payload: parsed.data.payload as Prisma.InputJsonValue,
              status: parsed.data.delayMs > 0 ? "DELAYED" : "WAITING",
              priority: parsed.data.priority,
              maxAttempts: queue.maxAttempts,
              idempotencyKey: parsed.data.idempotencyKey ?? null,
              correlationId,
              scheduledFor:
                parsed.data.delayMs > 0 ? new Date(Date.now() + parsed.data.delayMs) : null,
            },
          });
        },
      });

      if (!replayed) {
        try {
          const bullJobId = await queueManager.enqueue({
            projectId: ctx.projectId,
            queueSlug: queue.slug,
            jobDbId: job.id,
            name: job.name,
            payload: parsed.data.payload,
            priority: job.priority,
            delayMs: parsed.data.delayMs,
            maxAttempts: queue.maxAttempts,
            initialDelayMs: queue.initialDelayMs,
            correlationId,
          });

          if (bullJobId) {
            await prisma.job.update({
              where: { id: job.id },
              data: { bullJobId },
            });
          }
        } catch {
          // Mantém registro persistido caso Redis esteja indisponível momentaneamente
        }

        await writeAuditLog({
          organizationId: ctx.organizationId,
          projectId: ctx.projectId,
          actorId: request.auth?.userId,
          action: "job.enqueued",
          resource: "job",
          resourceId: job.id,
          correlationId,
          details: { queueSlug: queue.slug, name: job.name, priority: job.priority },
        });
      }

      return reply.status(replayed ? 200 : 201).send({
        job,
        idempotentReplay: replayed,
      });
    }
  );

  app.get<{ Params: { projectId: string; jobId: string } }>(
    "/api/v1/projects/:projectId/jobs/:jobId",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Inspeciona detalhes do job, histórico de tentativas e logs" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "jobs:read",
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.jobId, "jobId")) return;

      const job = await prisma.job.findFirst({
        where: { id: request.params.jobId, queue: { projectId: ctx.projectId } },
        include: {
          queue: { select: { id: true, name: true, slug: true } },
          attemptHistory: { orderBy: { attemptNum: "asc" } },
        },
      });

      if (!job) {
        return reply.status(404).send({ error: "Job não encontrado." });
      }

      const logs = await prisma.auditLog.findMany({
        where: { projectId: ctx.projectId, correlationId: job.correlationId },
        orderBy: { createdAt: "desc" },
        take: 30,
      });

      return { job, logs };
    }
  );

  app.post<{ Params: { projectId: string; jobId: string } }>(
    "/api/v1/projects/:projectId/jobs/:jobId/retry",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Reenfileira manualmente um job" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "jobs:write",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.jobId, "jobId")) return;

      const job = await prisma.job.findFirst({
        where: { id: request.params.jobId, queue: { projectId: ctx.projectId, deletedAt: null } },
        include: { queue: true },
      });

      if (!job) return reply.status(404).send({ error: "Job não encontrado." });
      if (job.status === "ACTIVE" || job.status === "WAITING") {
        return reply.status(409).send({ error: "Este job já está em fila ou em execução." });
      }

      const retryBullId = `${job.id}:retry:${Date.now()}`;
      const updated = await prisma.job.update({
        where: { id: job.id },
        data: { status: "WAITING", errorMessage: null, bullJobId: retryBullId },
      });

      await queueManager
        .enqueue({
          projectId: ctx.projectId,
          queueSlug: job.queue.slug,
          jobDbId: job.id,
          customBullJobId: retryBullId,
          name: job.name,
          payload: (job.payload ?? {}) as Record<string, unknown>,
          priority: job.priority,
          delayMs: 0,
          maxAttempts: job.queue.maxAttempts,
          initialDelayMs: job.queue.initialDelayMs,
          correlationId: job.correlationId,
        })
        .catch(() => {});

      return { job: updated };
    }
  );

  app.post<{ Params: { projectId: string; jobId: string } }>(
    "/api/v1/projects/:projectId/jobs/:jobId/cancel",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Cancela job pendente ou agendado" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "jobs:write",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.jobId, "jobId")) return;

      const job = await prisma.job.findFirst({
        where: { id: request.params.jobId, queue: { projectId: ctx.projectId } },
        include: { queue: { select: { slug: true } } },
      });
      if (!job) return reply.status(404).send({ error: "Job não encontrado." });
      if (job.status === "COMPLETED" || job.status === "CANCELLED") {
        return reply.status(409).send({ error: "Não é possível cancelar um job já finalizado ou cancelado." });
      }

      // Remove efetivamente da fila BullMQ antes de persistir o estado CANCELLED (PQ-AUD-08)
      await queueManager
        .removeJob(ctx.projectId, job.queue.slug, job.bullJobId ?? job.id)
        .catch(() => {});

      const updated = await prisma.job.update({
        where: { id: job.id },
        data: { status: "CANCELLED", errorMessage: "Cancelado manualmente pelo operador." },
      });

      return { job: updated };
    }
  );
}
