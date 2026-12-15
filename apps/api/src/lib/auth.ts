import type { ServerEnv } from "@pulsequeue/config";
import { prisma, type OrgRole } from "@pulsequeue/database";
import { sha256Hex, verifySessionToken } from "@pulsequeue/shared";
import type { FastifyReply, FastifyRequest } from "fastify";

export interface AuthenticatedContext {
  kind: "user" | "api_key";
  userId?: string;
  email?: string;
  name?: string;
  apiKeyId?: string;
  projectId?: string;
  scopes?: string[];
}

declare module "fastify" {
  interface FastifyRequest {
    auth?: AuthenticatedContext;
  }
}

const revokedTokens = new Set<string>();
const apiKeyWindows = new Map<string, { count: number; resetAt: number }>();

export function revokeSessionToken(token: string): void {
  revokedTokens.add(sha256Hex(token));
}

function checkApiKeyRateLimit(apiKeyId: string, maxPerMinute: number): boolean {
  const now = Date.now();
  const bucket = apiKeyWindows.get(apiKeyId);
  if (!bucket || bucket.resetAt <= now) {
    apiKeyWindows.set(apiKeyId, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (bucket.count >= maxPerMinute) {
    return false;
  }
  bucket.count += 1;
  return true;
}

export function createAuthMiddleware(env: ServerEnv) {
  return async function authenticate(
    request: FastifyRequest,
    reply: FastifyReply
  ): Promise<void> {
    const apiKeyHeader = request.headers["x-api-key"];
    if (typeof apiKeyHeader === "string" && apiKeyHeader.trim().length > 0) {
      const keyHash = sha256Hex(apiKeyHeader.trim());
      const keyRecord = await prisma.apiKey.findUnique({
        where: { keyHash },
        select: {
          id: true,
          projectId: true,
          scopes: true,
          rateLimit: true,
          revokedAt: true,
        },
      });

      if (!keyRecord || keyRecord.revokedAt) {
        return reply.status(401).send({ error: "API Key inválida ou revogada." });
      }

      if (!checkApiKeyRateLimit(keyRecord.id, keyRecord.rateLimit)) {
        return reply.status(429).send({
          error: "Limite de requisições por minuto excedido para esta API Key.",
        });
      }

      void prisma.apiKey
        .update({
          where: { id: keyRecord.id },
          data: { lastUsedAt: new Date() },
        })
        .catch(() => {});

      request.auth = {
        kind: "api_key",
        apiKeyId: keyRecord.id,
        projectId: keyRecord.projectId,
        scopes: keyRecord.scopes,
      };
      return;
    }

    const authHeader = request.headers.authorization;
    const rawToken =
      typeof authHeader === "string" && authHeader.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : null;

    if (!rawToken) {
      return reply.status(401).send({ error: "Autenticação obrigatória." });
    }

    if (revokedTokens.has(sha256Hex(rawToken))) {
      return reply.status(401).send({ error: "Sessão encerrada. Faça login novamente." });
    }

    const payload = verifySessionToken(rawToken, env.JWT_SECRET);
    if (!payload) {
      return reply.status(401).send({ error: "Token de sessão inválido ou expirado." });
    }

    request.auth = {
      kind: "user",
      userId: payload.sub,
      email: payload.email,
      name: payload.name,
    };
  };
}

export async function assertProjectAccess(
  request: FastifyRequest,
  reply: FastifyReply,
  projectId: string,
  options?: { requiredScope?: string; minRole?: OrgRole[] }
): Promise<{ organizationId: string; projectId: string } | null> {
  const auth = request.auth;
  if (!auth) {
    reply.status(401).send({ error: "Não autenticado." });
    return null;
  }

  const project = await prisma.project.findFirst({
    where: { id: projectId, deletedAt: null },
    select: { id: true, organizationId: true },
  });

  if (!project) {
    reply.status(404).send({ error: "Projeto não encontrado." });
    return null;
  }

  if (auth.kind === "api_key") {
    if (auth.projectId !== project.id) {
      reply.status(403).send({ error: "API Key sem permissão para este projeto." });
      return null;
    }
    if (options?.requiredScope && !auth.scopes?.includes(options.requiredScope)) {
      reply.status(403).send({
        error: `Escopo obrigatório ausente na API Key: ${options.requiredScope}.`,
      });
      return null;
    }
    return { organizationId: project.organizationId, projectId: project.id };
  }

  const membership = await prisma.organizationMember.findUnique({
    where: {
      organizationId_userId: {
        organizationId: project.organizationId,
        userId: auth.userId!,
      },
    },
    select: { role: true },
  });

  if (!membership) {
    reply.status(403).send({ error: "Acesso negado a este projeto." });
    return null;
  }

  if (options?.minRole && !options.minRole.includes(membership.role)) {
    reply.status(403).send({ error: "Seu papel na organização não permite esta operação." });
    return null;
  }

  return { organizationId: project.organizationId, projectId: project.id };
}
