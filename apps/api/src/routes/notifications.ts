import type { ServerEnv } from "@pulsequeue/config";
import { prisma, type Prisma } from "@pulsequeue/database";
import { createNotificationSchema } from "@pulsequeue/shared";
import type { FastifyInstance } from "fastify";
import { assertProjectAccess, createAuthMiddleware } from "../lib/auth.js";
import type { QueueManager } from "../lib/queue-manager.js";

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

      const queueSlug =
        parsed.data.channel === "EMAIL"
          ? "email-notifications"
          : parsed.data.channel === "WHATSAPP"
            ? "whatsapp-messages"
            : "notification-http";

      await queueManager
        .enqueue({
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
