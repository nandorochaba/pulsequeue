import type { ServerEnv } from "@pulsequeue/config";
import { prisma } from "@pulsequeue/database";
import { createOrganizationSchema, createProjectSchema } from "@pulsequeue/shared";
import type { FastifyInstance } from "fastify";
import { assertProjectAccess, createAuthMiddleware } from "../lib/auth.js";
import { writeAuditLog } from "../services/audit.js";

const MAX_ORGS_PER_USER = 10;
const MAX_PROJECTS_PER_ORG = 20;

export async function registerOrganizationAndProjectRoutes(
  app: FastifyInstance,
  env: ServerEnv
): Promise<void> {
  const authenticate = createAuthMiddleware(env);

  app.get(
    "/api/v1/organizations",
    { preHandler: [authenticate], schema: { tags: ["Auth"], summary: "Lista organizações do usuário" } },
    async (request, reply) => {
      if (request.auth?.kind !== "user" || !request.auth.userId) {
        return reply.status(403).send({ error: "Disponível apenas para usuários autenticados." });
      }

      const memberships = await prisma.organizationMember.findMany({
        where: {
          userId: request.auth.userId,
          organization: { deletedAt: null },
        },
        include: {
          organization: {
            include: {
              projects: { where: { deletedAt: null }, orderBy: { createdAt: "asc" } },
              members: {
                include: { user: { select: { id: true, name: true, email: true } } },
              },
            },
          },
        },
      });

      return {
        organizations: memberships.map((m) => ({
          ...m.organization,
          role: m.role,
        })),
      };
    }
  );

  app.post(
    "/api/v1/organizations",
    { preHandler: [authenticate], schema: { tags: ["Auth"], summary: "Cria nova organização" } },
    async (request, reply) => {
      if (request.auth?.kind !== "user" || !request.auth.userId) {
        return reply.status(403).send({ error: "Disponível apenas para usuários autenticados." });
      }

      const parsed = createOrganizationSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." });
      }

      const ownedOrgsCount = await prisma.organizationMember.count({
        where: {
          userId: request.auth.userId,
          role: "OWNER",
          organization: { deletedAt: null },
        },
      });
      if (ownedOrgsCount >= MAX_ORGS_PER_USER) {
        return reply.status(422).send({
          error: `Limite máximo de ${MAX_ORGS_PER_USER} organizações ativas por usuário atingido.`,
        });
      }

      try {
        const org = await prisma.organization.create({
          data: {
            name: parsed.data.name,
            slug: parsed.data.slug,
            members: {
              create: { userId: request.auth.userId, role: "OWNER" },
            },
          },
        });

        await writeAuditLog({
          organizationId: org.id,
          actorId: request.auth.userId,
          action: "organization.created",
          resource: "organization",
          resourceId: org.id,
          correlationId: request.id,
        });

        return reply.status(201).send({ organization: org });
      } catch (err) {
        if ((err as { code?: string }).code === "P2002") {
          return reply.status(409).send({ error: "Já existe uma organização com este slug." });
        }
        throw err;
      }
    }
  );

  app.get(
    "/api/v1/projects",
    { preHandler: [authenticate], schema: { tags: ["Auth"], summary: "Lista projetos acessíveis pelo usuário" } },
    async (request) => {
      if (request.auth?.kind === "api_key" && request.auth.projectId) {
        const project = await prisma.project.findFirst({
          where: {
            id: request.auth.projectId,
            deletedAt: null,
            organization: { deletedAt: null },
          },
        });
        return { projects: project ? [project] : [] };
      }

      const projects = await prisma.project.findMany({
        where: {
          deletedAt: null,
          organization: {
            deletedAt: null,
            members: { some: { userId: request.auth!.userId! } },
          },
        },
        include: {
          organization: { select: { id: true, name: true, slug: true } },
          _count: { select: { queues: true, webhookEndpoints: true, apiKeys: true } },
        },
        orderBy: { createdAt: "asc" },
      });

      return { projects };
    }
  );

  app.post(
    "/api/v1/projects",
    { preHandler: [authenticate], schema: { tags: ["Auth"], summary: "Cria novo projeto em uma organização" } },
    async (request, reply) => {
      if (request.auth?.kind !== "user" || !request.auth.userId) {
        return reply.status(403).send({ error: "Disponível apenas para usuários autenticados." });
      }

      const parsed = createProjectSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." });
      }

      const membership = await prisma.organizationMember.findFirst({
        where: {
          organizationId: parsed.data.organizationId,
          userId: request.auth.userId,
          organization: { deletedAt: null },
        },
      });

      if (!membership || !["OWNER", "ADMIN"].includes(membership.role)) {
        return reply.status(403).send({ error: "Permissão insuficiente para criar projetos." });
      }

      const projectCount = await prisma.project.count({
        where: { organizationId: parsed.data.organizationId, deletedAt: null },
      });
      if (projectCount >= MAX_PROJECTS_PER_ORG) {
        return reply.status(422).send({
          error: `Limite máximo de ${MAX_PROJECTS_PER_ORG} projetos ativos por organização atingido.`,
        });
      }

      try {
        const project = await prisma.project.create({
          data: {
            organizationId: parsed.data.organizationId,
            name: parsed.data.name,
            slug: parsed.data.slug,
            description: parsed.data.description,
          },
        });

        await writeAuditLog({
          organizationId: project.organizationId,
          projectId: project.id,
          actorId: request.auth.userId,
          action: "project.created",
          resource: "project",
          resourceId: project.id,
          correlationId: request.id,
        });

        return reply.status(201).send({ project });
      } catch (err) {
        if ((err as { code?: string }).code === "P2002") {
          return reply.status(409).send({ error: "Já existe um projeto com este slug nesta organização." });
        }
        throw err;
      }
    }
  );

  app.delete<{ Params: { projectId: string } }>(
    "/api/v1/projects/:projectId",
    { preHandler: [authenticate], schema: { tags: ["Auth"], summary: "Exclusão lógica de projeto" } },
    async (request, reply) => {
      if (request.auth?.kind !== "user" || !request.auth.userId) {
        return reply.status(403).send({ error: "Apenas usuários autenticados podem excluir projetos." });
      }
      const ctx = await assertProjectAccess(request, reply, request.params.projectId, {
        minRole: ["OWNER", "ADMIN"],
      });
      if (!ctx) return;

      await prisma.project.update({
        where: { id: ctx.projectId },
        data: { deletedAt: new Date() },
      });

      await writeAuditLog({
        organizationId: ctx.organizationId,
        projectId: ctx.projectId,
        actorId: request.auth?.userId,
        action: "project.deleted",
        resource: "project",
        resourceId: ctx.projectId,
        correlationId: request.id,
      });

      return { ok: true };
    }
  );
}
