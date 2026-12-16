import type { ServerEnv } from "@pulsequeue/config";
import { prisma, type Prisma } from "@pulsequeue/database";
import { assertSafeOutboundUrl, createNotificationSchema } from "@pulsequeue/shared";
import type { FastifyInstance } from "fastify";
import { assertProjectAccess, createAuthMiddleware } from "../lib/auth.js";
import type { InternalQueueSlug, QueueManager } from "../lib/queue-manager.js";

export async function registerNotificationRoutes(
  app: FastifyInstance,
  env: ServerEnv,
  queueManager: QueueManager
): Promise<void> {
  const authenticate = createAuthMiddleware(env);

  app.get<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/notifications",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Lista eventos de notificação assíncrona do projeto" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "jobs:read",
      });
      if (!ctx) return;

      const notifications = await prisma.notificationEvent.findMany({
        where: { projectId: ctx.projectId },
        orderBy: { createdAt: "desc" },
        take: 100,
      });
      return { notifications };
    }
  );

  app.post<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/notifications",
    { preHandler: [authenticate], schema: { tags: ["Jobs"], summary: "Enfileira notificação assíncrona (e-mail, webhook, WhatsApp ou HTTP)" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "notifications:write",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;

      const parsed = createNotificationSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Notificação inválida." });
      }

      // Validação DNS anti-SSRF já na borda da API antes de enfileirar (PQ-AUD-02)
      if (
        (parsed.data.channel === "WEBHOOK" || parsed.data.channel === "HTTP") &&
        env.NODE_ENV !== "test"
      ) {
        try {
          await assertSafeOutboundUrl(parsed.data.recipient);
        } catch (err) {
          return reply.status(400).send({
            error: err instanceof Error ? err.message : "URL de destino bloqueada por política anti-SSRF.",
          });
        }
      }

      const notification = await prisma.notificationEvent.create({
        data: {
          projectId: ctx.projectId,
          channel: parsed.data.channel,
          recipient: parsed.data.recipient,
          subject: parsed.data.subject,
          payload: parsed.data.payload as Prisma.InputJsonValue,
          correlationId: request.id,
        },
      });

      const queueSlug: InternalQueueSlug =
        parsed.data.channel === "EMAIL"
          ? "email-notifications"
          : parsed.data.channel === "WHATSAPP"
            ? "whatsapp-messages"
            : "notification-http";

      // Enfileira exclusivamente na fila interna isolada (PQ-AUD-01 / PQ-AUD-03)
      await queueManager
        .enqueueInternal({
          projectId: ctx.projectId,
          queueSlug,
          jobDbId: notification.id,
          name: `notify:${parsed.data.channel.toLowerCase()}`,
          payload: {
            notificationId: notification.id,
            channel: parsed.data.channel,
            recipient: parsed.data.recipient,
            subject: parsed.data.subject,
            data: parsed.data.payload,
          },
          priority: 10,
          delayMs: 0,
          maxAttempts: 5,
          initialDelayMs: 2000,
          correlationId: request.id,
        })
        .catch(() => {});

      return reply.status(202).send({ notification });
    }
  );
}
