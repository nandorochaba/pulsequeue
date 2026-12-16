import type { ServerEnv } from "@pulsequeue/config";
import { prisma } from "@pulsequeue/database";
import {
  DUMMY_PASSWORD_HASH,
  forgotPasswordSchema,
  hashPassword,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from "@pulsequeue/shared";
import type { FastifyInstance } from "fastify";
import {
  checkLoginAllowedAsync,
  clearLoginFailures,
  consumePasswordResetToken,
  createAuthMiddleware,
  issuePasswordResetToken,
  recordLoginFailure,
  revokeSessionToken,
} from "../lib/auth.js";
import { writeAuditLog } from "../services/audit.js";

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

export async function registerAuthRoutes(app: FastifyInstance, env: ServerEnv): Promise<void> {
  const authenticate = createAuthMiddleware(env);

  app.post(
    "/api/v1/auth/register",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
      schema: { tags: ["Auth"], summary: "Cria conta de usuário e organização inicial" },
    },
    async (request, reply) => {
      const parsed = registerSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." });
      }

      const existing = await prisma.user.findUnique({ where: { email: parsed.data.email } });
      if (existing) {
        return reply.status(409).send({ error: "Não foi possível concluir o cadastro com este e-mail." });
      }

      const orgName = parsed.data.organizationName ?? `${parsed.data.name} Workspace`;
      const orgSlug = `${slugify(orgName) || "workspace"}-${Date.now().toString(36)}`;
      const passwordHash = hashPassword(parsed.data.password);

      const created = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            name: parsed.data.name,
            email: parsed.data.email,
            passwordHash,
          },
        });

        const org = await tx.organization.create({
          data: {
            name: orgName,
            slug: orgSlug,
            members: {
              create: {
                userId: user.id,
                role: "OWNER",
              },
            },
            projects: {
              create: {
                name: "Projeto Principal",
                slug: "principal",
                description: "Projeto inicial criado automaticamente",
              },
            },
          },
          include: { projects: true },
        });

        return { user, org };
      });

      const token = signSessionToken(
        {
          sub: created.user.id,
          email: created.user.email,
          name: created.user.name,
          ver: created.user.tokenVersion,
        },
        env.JWT_SECRET,
        env.SESSION_TTL_HOURS
      );

      await writeAuditLog({
        organizationId: created.org.id,
        actorId: created.user.id,
        action: "auth.register",
        resource: "user",
        resourceId: created.user.id,
        correlationId: request.id,
      });

      return reply.status(201).send({
        token,
        user: {
          id: created.user.id,
          name: created.user.name,
          email: created.user.email,
        },
        organization: {
          id: created.org.id,
          name: created.org.name,
          slug: created.org.slug,
        },
        defaultProjectId: created.org.projects[0]?.id ?? null,
      });
    }
  );

  app.post(
    "/api/v1/auth/login",
    {
      config: { rateLimit: { max: 15, timeWindow: "1 minute" } },
      schema: { tags: ["Auth"], summary: "Autentica usuário e retorna token de sessão" },
    },
    async (request, reply) => {
      const parsed = loginSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Credenciais inválidas." });
      }

      const identityKey = `${request.ip}:${parsed.data.email}`;
      const attemptState = await checkLoginAllowedAsync(identityKey);
      if (!attemptState.allowed) {
        reply.header("Retry-After", String(attemptState.retryAfterSec ?? 900));
        return reply.status(429).send({
          error: "Muitas tentativas de login. Aguarde antes de tentar novamente.",
        });
      }

      const user = await prisma.user.findFirst({
        where: { email: parsed.data.email, deletedAt: null, isActive: true },
      });

      // Equalização de tempo (scrypt sempre executado) para mitigar enumeração por timing (PQ-AUD-07)
      const hashToCheck = user ? user.passwordHash : DUMMY_PASSWORD_HASH;
      const passwordValid = verifyPassword(parsed.data.password, hashToCheck);

      if (!user || !passwordValid) {
        await recordLoginFailure(identityKey);
        return reply.status(401).send({ error: "E-mail ou senha inválidos." });
      }

      clearLoginFailures(identityKey);

      const token = signSessionToken(
        {
          sub: user.id,
          email: user.email,
          name: user.name,
          ver: user.tokenVersion,
        },
        env.JWT_SECRET,
        env.SESSION_TTL_HOURS
      );

      await writeAuditLog({
        actorId: user.id,
        action: "auth.login",
        resource: "user",
        resourceId: user.id,
        correlationId: request.id,
      });

      return {
        token,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
        },
      };
    }
  );

  app.post(
    "/api/v1/auth/logout",
    { preHandler: [authenticate], schema: { tags: ["Auth"], summary: "Revoga o token de sessão atual" } },
    async (request) => {
      const authHeader = request.headers.authorization;
      if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        const rawToken = authHeader.slice(7).trim();
        const verified = verifySessionToken(rawToken, env.JWT_SECRET);
        revokeSessionToken(rawToken, verified?.exp);
      }
      return { ok: true, message: "Sessão encerrada com sucesso." };
    }
  );

  app.post(
    "/api/v1/auth/forgot-password",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
      schema: { tags: ["Auth"], summary: "Solicita recuperação de senha com token de uso único (15 min)" },
    },
    async (request, reply) => {
      const parsed = forgotPasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: "Informe um e-mail válido." });
      }

      if (env.NODE_ENV !== "test") {
        const user = await prisma.user.findFirst({
          where: { email: parsed.data.email, deletedAt: null, isActive: true },
          select: { id: true, email: true },
        });
        if (user) {
          // Token de uso único armazenado apenas em hash SHA-256 (Redis/memória);
          // nunca persistido em tabelas de projeto ou retornado na resposta HTTP.
          await issuePasswordResetToken(user.id);
          await writeAuditLog({
            actorId: user.id,
            action: "auth.password_reset.requested",
            resource: "user",
            resourceId: user.id,
            correlationId: request.id,
          });
        }
      }

      // Resposta constante para evitar enumeração de contas
      return {
        ok: true,
        message: "Se o e-mail estiver cadastrado, as instruções de recuperação serão enviadas.",
      };
    }
  );

  app.post(
    "/api/v1/auth/reset-password",
    {
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
      schema: { tags: ["Auth"], summary: "Redefine senha consumindo token de uso único" },
    },
    async (request, reply) => {
      const parsed = resetPasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." });
      }

      const userId = await consumePasswordResetToken(parsed.data.token);
      if (!userId) {
        return reply.status(400).send({ error: "Token de redefinição inválido ou expirado." });
      }

      const user = await prisma.user.findFirst({
        where: { id: userId, deletedAt: null, isActive: true },
        select: { id: true, email: true },
      });
      if (!user) {
        return reply.status(400).send({ error: "Token de redefinição inválido ou expirado." });
      }

      // Incrementa tokenVersion para invalidar imediatamente todas as sessões JWT anteriores (PQ-AUD-07)
      await prisma.user.update({
        where: { id: user.id },
        data: {
          passwordHash: hashPassword(parsed.data.newPassword),
          tokenVersion: { increment: 1 },
        },
      });

      clearLoginFailures(`${request.ip}:${user.email}`);

      await writeAuditLog({
        actorId: user.id,
        action: "auth.password_reset.completed",
        resource: "user",
        resourceId: user.id,
        correlationId: request.id,
      });

      return { ok: true, message: "Senha redefinida com sucesso." };
    }
  );

  app.get(
    "/api/v1/auth/me",
    { preHandler: [authenticate], schema: { tags: ["Auth"], summary: "Retorna perfil autenticado e organizações" } },
    async (request, reply) => {
      if (request.auth?.kind !== "user" || !request.auth.userId) {
        return reply.status(403).send({ error: "Endpoint disponível apenas para sessão de usuário." });
      }

      const user = await prisma.user.findFirst({
        where: { id: request.auth.userId, deletedAt: null, isActive: true },
        select: {
          id: true,
          name: true,
          email: true,
          memberships: {
            where: { organization: { deletedAt: null } },
            select: {
              role: true,
              organization: {
                select: {
                  id: true,
                  name: true,
                  slug: true,
                  projects: {
                    where: { deletedAt: null },
                    select: { id: true, name: true, slug: true, description: true, isDemo: true },
                    orderBy: { createdAt: "asc" },
                  },
                },
              },
            },
          },
        },
      });

      if (!user) {
        return reply.status(401).send({ error: "Usuário não encontrado ou desativado." });
      }

      return {
        user: { id: user.id, name: user.name, email: user.email },
        organizations: user.memberships.map((m) => ({
          id: m.organization.id,
          name: m.organization.name,
          slug: m.organization.slug,
          role: m.role,
          projects: m.organization.projects,
        })),
      };
    }
  );
}
