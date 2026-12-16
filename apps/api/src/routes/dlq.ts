import type { ServerEnv } from "@pulsequeue/config";
import { prisma, type Prisma } from "@pulsequeue/database";
import type { FastifyInstance } from "fastify";
import { assertProjectAccess, assertUuidParam, createAuthMiddleware } from "../lib/auth.js";
import type { QueueManager } from "../lib/queue-manager.js";
import { writeAuditLog } from "../services/audit.js";

export async function registerDlqRoutes(
  app: FastifyInstance,
  env: ServerEnv,
  queueManager: QueueManager
): Promise<void> {
  const authenticate = createAuthMiddleware(env);

  app.get<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/dlq",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Lista tarefas na Dead Letter Queue com resumo de causas" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "dlq:manage",
      });
      if (!ctx) return;

      const items = await prisma.deadLetterJob.findMany({
        where: { queue: { projectId: ctx.projectId } },
        include: { queue: { select: { id: true, name: true, slug: true } } },
        orderBy: { createdAt: "desc" },
        take: 100,
      });

      const reasons = new Map<string, number>();
      const queuesAffected = new Set<string>();
      const last24h = Date.now() - 24 * 3600 * 1000;
      let recentCount = 0;

      for (const item of items) {
        queuesAffected.add(item.queueId);
        if (item.createdAt.getTime() >= last24h) recentCount += 1;
        const shortReason = item.failureReason.split(":")[0]?.trim() || item.failureReason;
        reasons.set(shortReason, (reasons.get(shortReason) ?? 0) + 1);
      }

      const topReason =
        [...reasons.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "Nenhuma falha";

      return {
        items,
        summary: {
          total: items.length,
          recent24h: recentCount,
          topReason,
          queuesAffected: queuesAffected.size,
        },
      };
    }
  );

  app.post<{ Params: { projectId: string; dlqId: string } }>(
    "/api/v1/projects/:projectId/dlq/:dlqId/reprocess",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Reprocessa manualmente um item da DLQ" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "dlq:manage",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.dlqId, "dlqId")) return;

      // Reivindicação atômica com `reprocessedAt: null` elimina race conditions de reprocessamento duplo (PQ-AUD-08)
      const claimed = await prisma.$transaction(async (tx) => {
        const updateRes = await tx.deadLetterJob.updateMany({
          where: {
            id: request.params.dlqId,
            queue: { projectId: ctx.projectId, deletedAt: null },
            reprocessedAt: null,
          },
          data: { reprocessedAt: new Date() },
        });

        if (updateRes.count === 0) {
          const exists = await tx.deadLetterJob.findFirst({
            where: { id: request.params.dlqId, queue: { projectId: ctx.projectId } },
            select: { id: true, reprocessedAt: true },
          });
          if (exists) {
            return { status: "already_reprocessed" as const };
          }
          return { status: "not_found" as const };
        }

        const dlqItem = await tx.deadLetterJob.findUniqueOrThrow({
          where: { id: request.params.dlqId },
          include: { queue: true },
        });

        const newJob = await tx.job.create({
          data: {
            queueId: dlqItem.queueId,
            name: dlqItem.name,
            payload: dlqItem.payload as Prisma.InputJsonValue,
            status: "WAITING",
            priority: 5,
            maxAttempts: dlqItem.queue.maxAttempts,
            correlationId: request.id,
          },
        });

        return { status: "claimed" as const, dlqItem, newJob };
      });

      if (claimed.status === "not_found") {
        return reply.status(404).send({ error: "Registro não encontrado na DLQ." });
      }
      if (claimed.status === "already_reprocessed") {
        return reply.status(409).send({ error: "Este item da DLQ já foi reprocessado." });
      }

      const { dlqItem, newJob } = claimed;

      try {
        await queueManager.enqueue({
          projectId: ctx.projectId,
          queueSlug: dlqItem.queue.slug,
          jobDbId: newJob.id,
          name: newJob.name,
          payload: (dlqItem.payload ?? {}) as Record<string, unknown>,
          priority: newJob.priority,
          delayMs: 0,
          maxAttempts: dlqItem.queue.maxAttempts,
          initialDelayMs: dlqItem.queue.initialDelayMs,
          correlationId: request.id,
        });
      } catch {
        await prisma.$transaction([
          prisma.job.update({
            where: { id: newJob.id },
            data: { status: "FAILED", errorMessage: "Falha ao enfileirar no Redis durante reprocessamento." },
          }),
          prisma.deadLetterJob.update({
            where: { id: dlqItem.id },
            data: { reprocessedAt: null },
          }),
        ]);
        return reply.status(503).send({
          error: "Redis indisponível para enfileirar o reprocessamento. Tente novamente.",
        });
      }

      await writeAuditLog({
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        actorId: request.auth?.userId,
        action: "dlq.reprocessed",
        resource: "dead_letter_job",
        resourceId: dlqItem.id,
        correlationId: request.id,
        details: { newJobId: newJob.id },
      });

      return { ok: true, job: newJob };
    }
  );

  app.post<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/dlq/reprocess-batch",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Reprocessa em lote itens pendentes da DLQ" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "dlq:manage",
        minRole: ["OWNER", "ADMIN"],
      });
      if (!ctx) return;

      const candidates = await prisma.deadLetterJob.findMany({
        where: { queue: { projectId: ctx.projectId, deletedAt: null }, reprocessedAt: null },
        include: { queue: true },
        take: 50,
      });

      let reprocessed = 0;
      for (const item of candidates) {
        // Reivindicação atômica por item evita duplicação entre duas chamadas concorrentes de batch (PQ-AUD-08)
        const claimedJob = await prisma.$transaction(async (tx) => {
          const updated = await tx.deadLetterJob.updateMany({
            where: { id: item.id, reprocessedAt: null },
            data: { reprocessedAt: new Date() },
          });
          if (updated.count === 0) return null;
          return tx.job.create({
            data: {
              queueId: item.queueId,
              name: item.name,
              payload: item.payload as Prisma.InputJsonValue,
              status: "WAITING",
              priority: 5,
              maxAttempts: item.queue.maxAttempts,
              correlationId: request.id,
            },
          });
        });

        if (!claimedJob) continue;

        try {
          await queueManager.enqueue({
            projectId: ctx.projectId,
            queueSlug: item.queue.slug,
            jobDbId: claimedJob.id,
            name: claimedJob.name,
            payload: (item.payload ?? {}) as Record<string, unknown>,
            priority: claimedJob.priority,
            delayMs: 0,
            maxAttempts: item.queue.maxAttempts,
            initialDelayMs: item.queue.initialDelayMs,
            correlationId: request.id,
          });
          reprocessed += 1;
        } catch {
          await prisma.$transaction([
            prisma.job.update({
              where: { id: claimedJob.id },
              data: { status: "FAILED", errorMessage: "Falha ao enfileirar no Redis durante reprocessamento em lote." },
            }),
            prisma.deadLetterJob.update({
              where: { id: item.id },
              data: { reprocessedAt: null },
            }),
          ]);
        }
      }

      return { ok: true, reprocessed };
    }
  );

  app.delete<{ Params: { projectId: string }; Querystring: { all?: string } }>(
    "/api/v1/projects/:projectId/dlq",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Limpa itens já reprocessados da DLQ" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "dlq:manage",
        minRole: ["OWNER", "ADMIN"],
      });
      if (!ctx) return;

      const clearAll = request.query.all === "true";
      const deleted = await prisma.deadLetterJob.deleteMany({
        where: {
          queue: { projectId: ctx.projectId },
          ...(clearAll ? {} : { reprocessedAt: { not: null } }),
        },
      });

      return { ok: true, deleted: deleted.count };
    }
  );
}
