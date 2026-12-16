import type { ServerEnv } from "@pulsequeue/config";
import { prisma } from "@pulsequeue/database";
import { createApiKeySchema, generateApiKey } from "@pulsequeue/shared";
import type { FastifyInstance } from "fastify";
import { assertProjectAccess, assertUuidParam, createAuthMiddleware } from "../lib/auth.js";
import { writeAuditLog } from "../services/audit.js";

export async function registerApiKeyRoutes(app: FastifyInstance, env: ServerEnv): Promise<void> {
  const authenticate = createAuthMiddleware(env);

  app.get<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/api-keys",
    { preHandler: [authenticate], schema: { tags: ["Auth"], summary: "Lista API Keys do projeto sem expor segredos" } },
    async (request, reply) => {
      if (request.auth?.kind !== "user" || !request.auth.userId) {
        return reply.status(403).send({ error: "Apenas usuários autenticados podem listar API Keys." });
      }
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        minRole: ["OWNER", "ADMIN", "MEMBER", "VIEWER"],
      });
      if (!ctx) return;

      const apiKeys = await prisma.apiKey.findMany({
        where: { projectId: ctx.projectId },
        select: {
          id: true,
          name: true,
          keyPrefix: true,
          scopes: true,
          rateLimit: true,
          lastUsedAt: true,
          revokedAt: true,
          createdAt: true,
          creator: { select: { name: true, email: true } },
        },
        orderBy: { createdAt: "desc" },
      });

      return { apiKeys };
    }
  );

  app.post<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId/api-keys",
    { preHandler: [authenticate], schema: { tags: ["Auth"], summary: "Gera nova API Key exibindo o segredo uma única vez" } },
    async (request, reply) => {
      if (request.auth?.kind !== "user" || !request.auth.userId) {
        return reply.status(403).send({ error: "Apenas usuários autenticados podem emitir API Keys." });
      }

      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        minRole: ["OWNER", "ADMIN"],
      });
      if (!ctx) return;

      const parsed = createApiKeySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." });
      }

      const generated = generateApiKey("live");

      const record = await prisma.apiKey.create({
        data: {
          projectId: ctx.projectId,
          createdBy: request.auth.userId,
          name: parsed.data.name,
          keyPrefix: generated.keyPrefix,
          keyHash: generated.keyHash,
          scopes: parsed.data.scopes,
          rateLimit: parsed.data.rateLimit,
        },
        select: {
          id: true,
          name: true,
          keyPrefix: true,
          scopes: true,
          rateLimit: true,
          createdAt: true,
        },
      });

      await writeAuditLog({
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        actorId: request.auth.userId,
        action: "api_key.created",
        resource: "api_key",
        resourceId: record.id,
        correlationId: request.id,
        details: { keyPrefix: record.keyPrefix, scopes: record.scopes },
      });

      return reply.status(201).send({
        apiKey: record,
        rawKey: generated.rawKey,
        warning: "Copie esta chave agora. Ela não será exibida novamente.",
      });
    }
  );

  app.post<{ Params: { projectId: string; keyId: string } }>(
    "/api/v1/projects/:projectId/api-keys/:keyId/revoke",
    { preHandler: [authenticate], schema: { tags: ["Auth"], summary: "Revoga uma API Key existente" } },
    async (request, reply) => {
      if (request.auth?.kind !== "user" || !request.auth.userId) {
        return reply.status(403).send({ error: "Apenas usuários autenticados podem revogar API Keys." });
      }
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        minRole: ["OWNER", "ADMIN"],
      });
      if (!ctx) return;
      if (!assertUuidParam(reply, request.params.keyId, "keyId")) return;

      const updated = await prisma.apiKey.updateMany({
        where: { id: request.params.keyId, projectId: ctx.projectId, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      if (updated.count === 0) {
        return reply.status(404).send({ error: "API Key não encontrada ou já revogada." });
      }

      await writeAuditLog({
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        actorId: request.auth?.userId,
        action: "api_key.revoked",
        resource: "api_key",
        resourceId: request.params.keyId,
        correlationId: request.id,
      });

      return { ok: true };
    }
  );
}
