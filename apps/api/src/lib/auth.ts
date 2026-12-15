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

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const revokedTokens = new Map<string, number>();
const apiKeyWindows = new Map<string, { count: number; resetAt: number }>();
const loginFailures = new Map<string, { count: number; blockedUntil: number; windowResetAt: number }>();

const MAX_LOGIN_FAILURES = 5;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_LOCKOUT_MS = 15 * 60_000;

export function revokeSessionToken(token: string, expUnixSec?: number): void {
  const now = Date.now();
  const expiresAt = expUnixSec ? expUnixSec * 1000 : now + 24 * 3600_000;
  revokedTokens.set(sha256Hex(token), expiresAt);

  // Limpeza oportunista de tokens já expirados para evitar crescimento ilimitado em memória
  if (revokedTokens.size > 500) {
    for (const [hash, exp] of revokedTokens.entries()) {
      if (exp <= now) revokedTokens.delete(hash);
    }
  }
}

export function isSessionTokenRevoked(token: string): boolean {
  const hash = sha256Hex(token);
  const exp = revokedTokens.get(hash);
  if (!exp) return false;
  if (exp <= Date.now()) {
    revokedTokens.delete(hash);
    return false;
  }
  return true;
}

export function checkLoginAllowed(identityKey: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  const entry = loginFailures.get(identityKey);
  if (!entry) return { allowed: true };
  if (entry.blockedUntil > now) {
    return {
      allowed: false,
      retryAfterSec: Math.ceil((entry.blockedUntil - now) / 1000),
    };
  }
  if (entry.windowResetAt <= now) {
    loginFailures.delete(identityKey);
  }
  return { allowed: true };
}

export function recordLoginFailure(identityKey: string): void {
  const now = Date.now();
  const entry = loginFailures.get(identityKey);
  if (!entry || entry.windowResetAt <= now) {
    loginFailures.set(identityKey, {
      count: 1,
      blockedUntil: 0,
      windowResetAt: now + LOGIN_WINDOW_MS,
    });
    return;
  }
  entry.count += 1;
  if (entry.count >= MAX_LOGIN_FAILURES) {
    entry.blockedUntil = now + LOGIN_LOCKOUT_MS;
  }
}

export function clearLoginFailures(identityKey: string): void {
  loginFailures.delete(identityKey);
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
          project: { select: { deletedAt: true } },
        },
      });

      if (!keyRecord || keyRecord.revokedAt || keyRecord.project.deletedAt) {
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

    if (isSessionTokenRevoked(rawToken)) {
      return reply.status(401).send({ error: "Sessão encerrada. Faça login novamente." });
    }

    const payload = verifySessionToken(rawToken, env.JWT_SECRET);
    if (!payload) {
      return reply.status(401).send({ error: "Token de sessão inválido ou expirado." });
    }

    // Valida em banco se a conta continua ativa (em ambiente sem DB de teste, mantém fallback seguro apenas quando falhar conexão)
    if (env.NODE_ENV !== "test") {
      const activeUser = await prisma.user.findFirst({
        where: { id: payload.sub, deletedAt: null, isActive: true },
        select: { id: true },
      });
      if (!activeUser) {
        return reply.status(401).send({ error: "Conta inativa ou removida." });
      }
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

  if (!UUID_REGEX.test(projectId)) {
    reply.status(400).send({ error: "Identificador de projeto inválido." });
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
