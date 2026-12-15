import { prisma, type Prisma } from "@pulsequeue/database";

export async function writeAuditLog(params: {
  organizationId?: string;
  projectId?: string;
  actorId?: string;
  action: string;
  resource: string;
  resourceId?: string;
  correlationId: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  await prisma.auditLog.create({
    data: {
      organizationId: params.organizationId ?? null,
      projectId: params.projectId ?? null,
      actorId: params.actorId ?? null,
      action: params.action,
      resource: params.resource,
      resourceId: params.resourceId ?? null,
      correlationId: params.correlationId,
      details: (params.details ?? {}) as Prisma.InputJsonValue,
    },
  });
}
