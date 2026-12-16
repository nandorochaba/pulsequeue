import type { ServerEnv } from "@pulsequeue/config";
import { prisma } from "@pulsequeue/database";
import { createQueueSchema, updateQueueSchema } from "@pulsequeue/shared";
import type { FastifyInstance } from "fastify";
import { assertProjectAccess, assertUuidParam, createAuthMiddleware } from "../lib/auth.js";
import type { QueueManager } from "../lib/queue-manager.js";
import { writeAuditLog } from "../services/audit.js";

const MAX_QUEUES_PER_PROJECT = 25;

export async function registerQueueRoutes(
  app: FastifyInstance,
  env: ServerEnv,
  queueManager: QueueManager
): Promise<void> {
  const authenticate = createAuthMiddleware(env);

  app.get<{ Params: { projectId: string }; Querystring: { q?: string; status?: string } }>(
    "/api/v1/projects/:projectId/queues",
    { preHandler: [authenticate], schema: { tags: ["Queues"], summary: "Lista filas do projeto com contadores operacionais" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "queues:read",
      });
      if (!ctx) return;

      const queues = await prisma.queue.findMany({
        where: {
          projectId: ctx.projectId,
          deletedAt: null,
          ...(request.query.status === "ACTIVE" || request.query.status === "PAUSED"
            ? { status: request.query.status }
            : {}),
          ...(request.query.q
            ? {
                OR: [
                  { name: { contains: request.query.q, mode: "insensitive" } },
                  { slug: { contains: request.query.q, mode: "insensitive" } },
                ],
              }
            : {}),
        },
        orderBy: { createdAt: "desc" },
      });

      const queueIds = queues.map((q) => q.id);
      const grouped =
        queueIds.length > 0
          ? await prisma.job.groupBy({
              by: ["queueId", "status"],
              where: { queueId: { in: queueIds } },
              _count: { _all: true },
            })
          : [];

      const countsByQueue = new Map<
        string,
        { waiting: number; active: number; completed: number; failed: number; delayed: number }
      >();

      for (const row of grouped) {
        const entry = countsByQueue.get(row.queueId) ?? {
          waiting: 0,
          active: 0,
          completed: 0,
          failed: 0,
          delayed: 0,
        };
        if (row.status === "WAITING" || row.status === "WAITING_RETRY") {
          entry.waiting += row._count._all;
        } else if (row.status === "ACTIVE") {
          entry.active += row._count._all;
        } else if (row.status === "COMPLETED") {
          entry.completed += row._count._all;
        } else if (row.status === "FAILED" || row.status === "CANCELLED") {
          entry.failed += row._count._all;
        } else if (row.status === "DELAYED") {
          entry.delayed += row._count._all;
        }
        countsByQueue.set(row.queueId, entry);
      }

      return {
        queues: queues.map((q) => {
          const stats = countsByQueue.get(q.id) ?? {
            waiting: 0,
            active: 0,
            completed: 0,
            failed: 0,
            delayed: 0,
          };
          const finished = stats.completed + stats.failed;
          const successRate = finished > 0 ? Number(((stats.completed / finished) * 100).toFixed(1)) : 100;
          return {
            ...q,
            stats,
            successRate,
            health: successRate >= 98 && q.status === "ACTIVE" ? "healthy" : successRate >= 90 ? "warning" : "degraded",
          };
        }),
      };
    }
  );

  app.post<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/queues",
    { preHandler: [authenticate], schema: { tags: ["Queues"], summary: "Cria nova fila de processamento" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "queues:write",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;

      const parsed = createQueueSchema.safeParse({
        ...(typeof request.body === "object" && request.body ? request.body : {}),
        projectId: ctx.projectId,
      });

      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." });
      }

      const activeQueuesCount = await prisma.queue.count({
        where: { projectId: ctx.projectId, deletedAt: null },
      });
      if (activeQueuesCount >= MAX_QUEUES_PER_PROJECT) {
        return reply.status(422).send({
          error: `Limite máximo de ${MAX_QUEUES_PER_PROJECT} filas ativas por projeto atingido.`,
        });
      }

      try {
        const queue = await prisma.queue.create({
          data: {
            projectId: ctx.projectId,
            name: parsed.data.name,
            slug: parsed.data.slug,
            description: parsed.data.description,
            concurrency: parsed.data.concurrency,
            maxAttempts: parsed.data.retryPolicy.maxAttempts,
            initialDelayMs: parsed.data.retryPolicy.initialDelayMs,
            backoffMult: parsed.data.retryPolicy.multiplier,
            maxDelayMs: parsed.data.retryPolicy.maxDelayMs,
          },
        });

        await writeAuditLog({
          organizationId: ctx.organizationId,
          projectId: ctx.projectId,
          actorId: request.auth?.userId,
          action: "queue.created",
          resource: "queue",
          resourceId: queue.id,
          correlationId: request.id,
          details: { slug: queue.slug, concurrency: queue.concurrency },
        });

        return reply.status(201).send({ queue });
      } catch (err) {
        if ((err as { code?: string }).code === "P2002") {
          return reply.status(409).send({ error: "Já existe uma fila com este identificador neste projeto." });
        }
        throw err;
      }
    }
  );

  app.patch<{ Params: { projectId: string; queueId: string } }>(
    "/api/v1/projects/:projectId/queues/:queueId",
    { preHandler: [authenticate], schema: { tags: ["Queues"], summary: "Atualiza configurações de concorrência e retry da fila" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "queues:write",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.queueId, "queueId")) return;

      const parsed = updateQueueSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." });
      }

      const existing = await prisma.queue.findFirst({
        where: { id: request.params.queueId, projectId: ctx.projectId, deletedAt: null },
      });
      if (!existing) {
        return reply.status(404).send({ error: "Fila não encontrada." });
      }

      const queue = await prisma.queue.update({
        where: { id: existing.id },
        data: {
          ...(parsed.data.name ? { name: parsed.data.name } : {}),
          ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
          ...(parsed.data.concurrency ? { concurrency: parsed.data.concurrency } : {}),
          ...(parsed.data.status ? { status: parsed.data.status } : {}),
          ...(parsed.data.retryPolicy?.maxAttempts ? { maxAttempts: parsed.data.retryPolicy.maxAttempts } : {}),
          ...(parsed.data.retryPolicy?.initialDelayMs ? { initialDelayMs: parsed.data.retryPolicy.initialDelayMs } : {}),
          ...(parsed.data.retryPolicy?.multiplier ? { backoffMult: parsed.data.retryPolicy.multiplier } : {}),
          ...(parsed.data.retryPolicy?.maxDelayMs ? { maxDelayMs: parsed.data.retryPolicy.maxDelayMs } : {}),
        },
      });

      if (parsed.data.status === "PAUSED") {
        await queueManager.pause(ctx.projectId, queue.slug).catch(() => {});
      } else if (parsed.data.status === "ACTIVE") {
        await queueManager.resume(ctx.projectId, queue.slug).catch(() => {});
      }

      await writeAuditLog({
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        actorId: request.auth?.userId,
        action: "queue.updated",
        resource: "queue",
        resourceId: queue.id,
        correlationId: request.id,
      });

      return { queue };
    }
  );

  app.post<{ Params: { projectId: string; queueId: string } }>(
    "/api/v1/projects/:projectId/queues/:queueId/pause",
    { preHandler: [authenticate], schema: { tags: ["Queues"], summary: "Pausa processamento da fila" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "queues:write",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.queueId, "queueId")) return;

      const queue = await prisma.queue.findFirst({
        where: { id: request.params.queueId, projectId: ctx.projectId, deletedAt: null },
      });
      if (!queue) return reply.status(404).send({ error: "Fila não encontrada." });

      const updated = await prisma.queue.update({
        where: { id: queue.id },
        data: { status: "PAUSED" },
      });
      await queueManager.pause(ctx.projectId, queue.slug).catch(() => {});
      return { queue: updated };
    }
  );

  app.post<{ Params: { projectId: string; queueId: string } }>(
    "/api/v1/projects/:projectId/queues/:queueId/resume",
    { preHandler: [authenticate], schema: { tags: ["Queues"], summary: "Retoma processamento da fila" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "queues:write",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.queueId, "queueId")) return;

      const queue = await prisma.queue.findFirst({
        where: { id: request.params.queueId, projectId: ctx.projectId, deletedAt: null },
      });
      if (!queue) return reply.status(404).send({ error: "Fila não encontrada." });

      const updated = await prisma.queue.update({
        where: { id: queue.id },
        data: { status: "ACTIVE" },
      });
      await queueManager.resume(ctx.projectId, queue.slug).catch(() => {});
      return { queue: updated };
    }
  );

  app.post<{ Params: { projectId: string; queueId: string } }>(
    "/api/v1/projects/:projectId/queues/:queueId/clean",
    { preHandler: [authenticate], schema: { tags: ["Queues"], summary: "Limpa jobs concluídos/falhos no Redis" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "queues:write",
        minRole: ["OWNER", "ADMIN"],
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.queueId, "queueId")) return;

      const queue = await prisma.queue.findFirst({
        where: { id: request.params.queueId, projectId: ctx.projectId, deletedAt: null },
      });
      if (!queue) return reply.status(404).send({ error: "Fila não encontrada." });

      await queueManager.clean(ctx.projectId, queue.slug).catch(() => {});
      return { ok: true };
    }
  );
}
