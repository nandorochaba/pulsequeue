import { resolveWebhookEncryptionKey, type ServerEnv } from "@pulsequeue/config";
import { prisma, type Prisma } from "@pulsequeue/database";
import {
  assertSafeOutboundUrl,
  createWebhookEndpointSchema,
  dispatchWebhookEventSchema,
  encryptSecret,
  generateWebhookSecret,
  verifyWebhookSignature,
  verifyWebhookSignatureSchema,
} from "@pulsequeue/shared";
import type { FastifyInstance } from "fastify";
import { assertProjectAccess, assertUuidParam, createAuthMiddleware } from "../lib/auth.js";
import type { QueueManager } from "../lib/queue-manager.js";
import { writeAuditLog } from "../services/audit.js";

const MAX_WEBHOOK_ENDPOINTS_PER_PROJECT = 25;

export async function registerWebhookRoutes(
  app: FastifyInstance,
  env: ServerEnv,
  queueManager: QueueManager
): Promise<void> {
  const authenticate = createAuthMiddleware(env);
  const webhookEncKey = resolveWebhookEncryptionKey(env);

  app.get<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/webhooks",
    { preHandler: [authenticate], schema: { tags: ["Webhooks"], summary: "Lista endpoints de webhook sem expor segredos" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "webhooks:read",
      });
      if (!ctx) return;

      const endpoints = await prisma.webhookEndpoint.findMany({
        where: { projectId: ctx.projectId, deletedAt: null },
        select: {
          id: true,
          url: true,
          description: true,
          events: true,
          isActive: true,
          timeoutMs: true,
          createdAt: true,
          updatedAt: true,
          deliveries: {
            select: { status: true, deliveredAt: true, createdAt: true },
            orderBy: { createdAt: "desc" },
            take: 100,
          },
        },
        orderBy: { createdAt: "desc" },
      });

      return {
        endpoints: endpoints.map((ep) => {
          const total = ep.deliveries.length;
          const ok = ep.deliveries.filter((d) => d.status === "SUCCESS").length;
          const successRate = total > 0 ? Number(((ok / total) * 100).toFixed(1)) : 100;
          const lastDeliveryAt = ep.deliveries[0]?.deliveredAt ?? ep.deliveries[0]?.createdAt ?? null;
          return {
            id: ep.id,
            url: ep.url,
            description: ep.description,
            events: ep.events,
            isActive: ep.isActive,
            timeoutMs: ep.timeoutMs,
            createdAt: ep.createdAt,
            successRate,
            totalDeliveries: total,
            lastDeliveryAt,
          };
        }),
      };
    }
  );

  app.post<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/webhooks",
    { preHandler: [authenticate], schema: { tags: ["Webhooks"], summary: "Cadastra endpoint e retorna segredo HMAC uma única vez" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "webhooks:write",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;

      const parsed = createWebhookEndpointSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." });
      }

      if (env.NODE_ENV !== "test") {
        try {
          await assertSafeOutboundUrl(parsed.data.url);
        } catch (err) {
          return reply.status(400).send({
            error: err instanceof Error ? err.message : "URL bloqueada por proteção anti-SSRF.",
          });
        }
      }

      const { rawSecret, secretHash } = generateWebhookSecret();
      const secretEnc = encryptSecret(rawSecret, webhookEncKey);

      // Verificação de cota + criação em transação serializada por projeto (evita race condition no teto de 25)
      const endpoint = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM projects WHERE id = ${ctx.projectId}::uuid FOR UPDATE`;
        const activeCount = await tx.webhookEndpoint.count({
          where: { projectId: ctx.projectId, deletedAt: null },
        });
        if (activeCount >= MAX_WEBHOOK_ENDPOINTS_PER_PROJECT) {
          return null;
        }
        return tx.webhookEndpoint.create({
          data: {
            projectId: ctx.projectId,
            url: parsed.data.url,
            description: parsed.data.description,
            events: parsed.data.events,
            secretHash,
            secretEnc,
            timeoutMs: parsed.data.timeoutMs,
          },
          select: {
            id: true,
            url: true,
            description: true,
            events: true,
            isActive: true,
            timeoutMs: true,
            createdAt: true,
          },
        });
      });

      if (!endpoint) {
        return reply.status(422).send({
          error: `Limite máximo de ${MAX_WEBHOOK_ENDPOINTS_PER_PROJECT} endpoints de webhook por projeto atingido.`,
        });
      }

      await writeAuditLog({
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        actorId: request.auth?.userId,
        action: "webhook.endpoint.created",
        resource: "webhook_endpoint",
        resourceId: endpoint.id,
        correlationId: request.id,
        details: { url: endpoint.url, events: endpoint.events },
      });

      return reply.status(201).send({
        endpoint,
        signingSecret: rawSecret,
        warning: "Guarde este segredo HMAC agora. Ele não será exibido novamente.",
      });
    }
  );

  app.post<{ Params: { projectId: string; endpointId: string } }>(
    "/api/v1/projects/:projectId/webhooks/:endpointId/rotate-secret",
    { preHandler: [authenticate], schema: { tags: ["Webhooks"], summary: "Rotaciona o segredo HMAC-SHA256 do endpoint" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "webhooks:write",
        minRole: ["OWNER", "ADMIN"],
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.endpointId, "endpointId")) return;

      const existing = await prisma.webhookEndpoint.findFirst({
        where: { id: request.params.endpointId, projectId: ctx.projectId, deletedAt: null },
      });
      if (!existing) return reply.status(404).send({ error: "Endpoint não encontrado." });

      const { rawSecret, secretHash } = generateWebhookSecret();
      const secretEnc = encryptSecret(rawSecret, webhookEncKey);

      await prisma.webhookEndpoint.update({
        where: { id: existing.id },
        data: { secretHash, secretEnc },
      });

      await writeAuditLog({
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        actorId: request.auth?.userId,
        action: "webhook.secret.rotated",
        resource: "webhook_endpoint",
        resourceId: existing.id,
        correlationId: request.id,
      });

      return {
        ok: true,
        signingSecret: rawSecret,
        warning: "Segredo rotacionado. Copie agora — não será exibido novamente.",
      };
    }
  );

  app.delete<{ Params: { projectId: string; endpointId: string } }>(
    "/api/v1/projects/:projectId/webhooks/:endpointId",
    { preHandler: [authenticate], schema: { tags: ["Webhooks"], summary: "Remove logicamente um endpoint de webhook" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "webhooks:write",
        minRole: ["OWNER", "ADMIN"],
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.endpointId, "endpointId")) return;

      const updated = await prisma.webhookEndpoint.updateMany({
        where: { id: request.params.endpointId, projectId: ctx.projectId, deletedAt: null },
        data: { deletedAt: new Date(), isActive: false },
      });
      if (updated.count === 0) return reply.status(404).send({ error: "Endpoint não encontrado." });
      return { ok: true };
    }
  );

  app.post<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/webhooks/events",
    { preHandler: [authenticate], schema: { tags: ["Webhooks"], summary: "Registra evento e agenda entregas assíncronas para endpoints inscritos" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "webhooks:write",
        minRole: ["OWNER", "ADMIN", "MEMBER"],
      });
      if (!ctx) return;

      const parsed = dispatchWebhookEventSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Evento inválido." });
      }

      const event = await prisma.webhookEvent.create({
        data: {
          projectId: ctx.projectId,
          eventType: parsed.data.eventType,
          payload: parsed.data.payload as Prisma.InputJsonValue,
          correlationId: request.id,
        },
      });

      const endpoints = await prisma.webhookEndpoint.findMany({
        where: {
          projectId: ctx.projectId,
          isActive: true,
          deletedAt: null,
          events: { has: parsed.data.eventType },
        },
      });

      const deliveries = [];
      for (const endpoint of endpoints) {
        const delivery = await prisma.webhookDelivery.create({
          data: {
            endpointId: endpoint.id,
            eventId: event.id,
            status: "PENDING",
          },
        });
        deliveries.push(delivery);

        // Enfileira exclusivamente na fila interna isolada (PQ-AUD-01 / PQ-AUD-03)
        await queueManager
          .enqueueInternal({
            projectId: ctx.projectId,
            queueSlug: "webhook-deliveries",
            jobDbId: delivery.id,
            name: `webhook:${parsed.data.eventType}`,
            payload: {
              deliveryId: delivery.id,
              endpointId: endpoint.id,
              eventId: event.id,
              eventType: parsed.data.eventType,
              body: parsed.data.payload,
            },
            priority: 5,
            delayMs: 0,
            maxAttempts: 5,
            initialDelayMs: 2000,
            correlationId: request.id,
          })
          .catch(() => {});
      }

      return reply.status(202).send({
        event,
        scheduledDeliveries: deliveries.length,
      });
    }
  );

  app.get<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/webhooks/deliveries",
    { preHandler: [authenticate], schema: { tags: ["Webhooks"], summary: "Lista histórico de entregas de webhooks" } },
    async (request, reply) => {
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        requiredScope: "webhooks:read",
      });
      if (!ctx) return;

      const deliveries = await prisma.webhookDelivery.findMany({
        where: { endpoint: { projectId: ctx.projectId } },
        include: {
          endpoint: { select: { id: true, url: true } },
          event: { select: { id: true, eventType: true, correlationId: true } },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
      });

      return { deliveries };
    }
  );

  app.post(
    "/api/v1/webhooks/verify-signature",
    {
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
      schema: { tags: ["Webhooks"], summary: "Utilitário de validação de assinatura HMAC-SHA256 e anti-replay" },
    },
    async (request, reply) => {
      const parsed = verifyWebhookSignatureSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: parsed.error.issues[0]?.message ?? "Informe payload, secret e signatureHeader válidos.",
        });
      }
      return verifyWebhookSignature({
        payload: parsed.data.payload,
        secret: parsed.data.secret,
        signatureHeader: parsed.data.signatureHeader,
      });
    }
  );
}
