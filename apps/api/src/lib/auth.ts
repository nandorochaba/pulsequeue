import { randomBytes } from "node:crypto";
import type { ServerEnv } from "@pulsequeue/config";
import { prisma, type OrgRole } from "@pulsequeue/database";
import { sha256Hex, verifySessionToken } from "@pulsequeue/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Redis } from "ioredis";

export interface AuthenticatedContext {
  kind: "user" | "api_key";
  userId?: string;
  email?: string;
  name?: string;
  tokenVersion?: number;
  rawToken?: string;
  apiKeyId?: string;
  projectId?: string;
  scopes?: string[];
}

declare module "fastify" {
  interface FastifyRequest {
    auth?: AuthenticatedContext;
  }
}

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value: string | undefined | null): value is string {
  return typeof value === "string" && UUID_REGEX.test(value);
}

export function assertUuidParam(
  reply: FastifyReply,
  value: string | undefined | null,
  label = "identificador"
): value is string {
  if (!isValidUuid(value)) {
    reply.status(400).send({ error: `Formato de ${label} inválido (UUID esperado).` });
    return false;
  }
  return true;
}

const revokedTokens = new Map<string, number>();
const apiKeyWindows = new Map<string, { count: number; resetAt: number }>();
const loginFailures = new Map<string, { count: number; blockedUntil: number; windowResetAt: number }>();
const passwordResetTokens = new Map<string, { userId: string; expiresAt: number }>();

const MAX_LOGIN_FAILURES = 5;
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_LOCKOUT_MS = 15 * 60_000;
const PASSWORD_RESET_TTL_SEC = 15 * 60;

// Scripts Lua atômicos para evitar janelas TOCTOU ou chaves órfãs sem TTL no Redis
const INCR_WINDOW_LUA = `
local c = redis.call("INCR", KEYS[1])
if c == 1 then
  redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[1]))
end
return c
`;

const RECORD_LOGIN_FAILURE_LUA = `
local c = redis.call("INCR", KEYS[1])
if c == 1 then
  redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[1]))
end
if c >= tonumber(ARGV[2]) then
  redis.call("SET", KEYS[2], "1", "PX", tonumber(ARGV[3]))
end
return c
`;

let authRedis: Redis | null = null;

export function setAuthRedisClient(client: Redis | null): void {
  authRedis = client;
}

function getReadyRedis(): Redis | null {
  if (authRedis && authRedis.status === "ready") {
    return authRedis;
  }
  return null;
}

export function revokeSessionToken(token: string, expUnixSec?: number): void {
  const now = Date.now();
  const hash = sha256Hex(token);
  const expiresAt = expUnixSec ? expUnixSec * 1000 : now + 24 * 3600_000;
  const ttlSec = Math.max(60, Math.ceil((expiresAt - now) / 1000));

  revokedTokens.set(hash, expiresAt);

  if (revokedTokens.size > 500) {
    for (const [h, exp] of revokedTokens.entries()) {
      if (exp <= now) revokedTokens.delete(h);
    }
  }

  const redis = getReadyRedis();
  if (redis) {
    void redis.set(`pq:auth:revoked:${hash}`, "1", "EX", ttlSec).catch(() => {});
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

export async function isSessionTokenRevokedAsync(token: string): Promise<boolean> {
  if (isSessionTokenRevoked(token)) return true;
  const redis = getReadyRedis();
  if (!redis) return false;
  try {
    const exists = await redis.exists(`pq:auth:revoked:${sha256Hex(token)}`);
    return exists === 1;
  } catch {
    return false;
  }
}

export async function issuePasswordResetToken(userId: string): Promise<string> {
  const rawToken = randomBytes(32).toString("hex");
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = Date.now() + PASSWORD_RESET_TTL_SEC * 1000;

  passwordResetTokens.set(tokenHash, { userId, expiresAt });

  const redis = getReadyRedis();
  if (redis) {
    try {
      await redis.set(`pq:auth:pwdreset:${tokenHash}`, userId, "EX", PASSWORD_RESET_TTL_SEC);
    } catch {
      // Fallback em memória já registrado
    }
  }

  return rawToken;
}

/**
 * Consome token de reset de senha de forma atômica (GETDEL no Redis),
 * eliminando janela TOCTOU sob requisições concorrentes (PQ-AUD-07).
 */
export async function consumePasswordResetToken(rawToken: string): Promise<string | null> {
  const tokenHash = sha256Hex(rawToken.trim());
  const now = Date.now();

  const redis = getReadyRedis();
  if (redis) {
    try {
      const key = `pq:auth:pwdreset:${tokenHash}`;
      const userId = await redis.getdel(key);
      passwordResetTokens.delete(tokenHash);
      if (userId) {
        return userId;
      }
      return null;
    } catch {
      // Fallback para mapa local se Redis indisponível
    }
  }

  const entry = passwordResetTokens.get(tokenHash);
  if (!entry) return null;
  passwordResetTokens.delete(tokenHash);
  if (entry.expiresAt <= now) return null;
  return entry.userId;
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

export async function checkLoginAllowedAsync(
  identityKey: string
): Promise<{ allowed: boolean; retryAfterSec?: number }> {
  const local = checkLoginAllowed(identityKey);
  if (!local.allowed) return local;

  const redis = getReadyRedis();
  if (!redis) return local;
  try {
    const ttl = await redis.ttl(`pq:auth:lockout:${sha256Hex(identityKey)}`);
    if (ttl > 0) {
      return { allowed: false, retryAfterSec: ttl };
    }
  } catch {
    // Fallback local
  }
  return { allowed: true };
}

export function recordLoginFailure(identityKey: string): Promise<void> {
  const now = Date.now();
  const entry = loginFailures.get(identityKey);
  if (!entry || entry.windowResetAt <= now) {
    loginFailures.set(identityKey, {
      count: 1,
      blockedUntil: 0,
      windowResetAt: now + LOGIN_WINDOW_MS,
    });
  } else {
    entry.count += 1;
    if (entry.count >= MAX_LOGIN_FAILURES) {
      entry.blockedUntil = now + LOGIN_LOCKOUT_MS;
    }
  }

  const redis = getReadyRedis();
  if (!redis) {
    return Promise.resolve();
  }

  const hash = sha256Hex(identityKey);
  const failKey = `pq:auth:fail:${hash}`;
  const lockKey = `pq:auth:lockout:${hash}`;
  return redis
    .eval(
      RECORD_LOGIN_FAILURE_LUA,
      2,
      failKey,
      lockKey,
      String(LOGIN_WINDOW_MS),
      String(MAX_LOGIN_FAILURES),
      String(LOGIN_LOCKOUT_MS)
    )
    .then(() => undefined)
    .catch(() => undefined);
}

export function clearLoginFailures(identityKey: string): void {
  loginFailures.delete(identityKey);
  const redis = getReadyRedis();
  if (redis) {
    const hash = sha256Hex(identityKey);
    void redis.del(`pq:auth:fail:${hash}`, `pq:auth:lockout:${hash}`).catch(() => {});
  }
}

async function checkApiKeyRateLimitAsync(apiKeyId: string, maxPerMinute: number): Promise<boolean> {
  const redis = getReadyRedis();
  if (redis) {
    try {
      const key = `pq:auth:apikey_rl:${apiKeyId}`;
      const count = Number(await redis.eval(INCR_WINDOW_LUA, 1, key, "60000"));
      return count <= maxPerMinute;
    } catch {
      // Fallback para mapa em memória
    }
  }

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
          project: {
            select: {
              deletedAt: true,
              organization: { select: { deletedAt: true } },
            },
          },
        },
      });

      if (
        !keyRecord ||
        keyRecord.revokedAt ||
        keyRecord.project.deletedAt ||
        keyRecord.project.organization.deletedAt
      ) {
        return reply.status(401).send({ error: "API Key inválida ou revogada." });
      }

      if (!(await checkApiKeyRateLimitAsync(keyRecord.id, keyRecord.rateLimit))) {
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

    if (await isSessionTokenRevokedAsync(rawToken)) {
      return reply.status(401).send({ error: "Sessão encerrada. Faça login novamente." });
    }

    const payload = verifySessionToken(rawToken, env.JWT_SECRET);
    if (!payload) {
      return reply.status(401).send({ error: "Token de sessão inválido ou expirado." });
    }

    if (env.NODE_ENV !== "test") {
      const activeUser = await prisma.user.findFirst({
        where: { id: payload.sub, deletedAt: null, isActive: true },
        select: { id: true, tokenVersion: true },
      });
      if (!activeUser) {
        return reply.status(401).send({ error: "Conta inativa ou removida." });
      }
      if (payload.ver !== undefined && activeUser.tokenVersion !== payload.ver) {
        return reply.status(401).send({ error: "Sessão invalidada após alteração de credenciais." });
      }
    }

    request.auth = {
      kind: "user",
      userId: payload.sub,
      email: payload.email,
      name: payload.name,
      tokenVersion: payload.ver,
      rawToken,
    };
  };
}

/**
 * Revalida periodicamente uma conexão de longa duração (ex.: stream SSE) para
 * encerrar imediatamente caso o JWT expire/seja revogado, a API Key seja revogada,
 * o membro seja removido ou o projeto seja excluído (PQ-AUD-06).
 */
export async function verifyActiveStreamAccess(
  auth: AuthenticatedContext,
  projectId: string,
  env: ServerEnv
): Promise<boolean> {
  if (auth.kind === "api_key") {
    if (!auth.apiKeyId) return false;
    const key = await prisma.apiKey.findUnique({
      where: { id: auth.apiKeyId },
      select: {
        revokedAt: true,
        projectId: true,
        project: { select: { deletedAt: true, organization: { select: { deletedAt: true } } } },
      },
    });
    return Boolean(
      key &&
        !key.revokedAt &&
        key.projectId === projectId &&
        !key.project.deletedAt &&
        !key.project.organization.deletedAt
    );
  }

  if (!auth.rawToken || !auth.userId) return false;
  if (await isSessionTokenRevokedAsync(auth.rawToken)) return false;

  const payload = verifySessionToken(auth.rawToken, env.JWT_SECRET);
  if (!payload) return false;

  if (env.NODE_ENV === "test") return true;

  const [user, project] = await Promise.all([
    prisma.user.findFirst({
      where: { id: auth.userId, deletedAt: null, isActive: true },
      select: { id: true, tokenVersion: true },
    }),
    prisma.project.findFirst({
      where: { id: projectId, deletedAt: null, organization: { deletedAt: null } },
      select: { organizationId: true },
    }),
  ]);

  if (!user || !project) return false;
  if (payload.ver !== undefined && user.tokenVersion !== payload.ver) return false;

  const membership = await prisma.organizationMember.findUnique({
    where: {
      organizationId_userId: {
        organizationId: project.organizationId,
        userId: auth.userId,
      },
    },
    select: { id: true },
  });
  return Boolean(membership);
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
    where: { id: projectId, deletedAt: null, organization: { deletedAt: null } },
    select: { id: true, organizationId: true },
  });

  if (!project) {
    reply.status(404).send({ error: "Projeto não encontrado." });
    return null;
  }

  if (auth.kind === "api_key") {
    if (!options?.requiredScope && options?.minRole) {
      reply.status(403).send({ error: "Operação restrita a usuários autenticados." });
      return null;
    }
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
