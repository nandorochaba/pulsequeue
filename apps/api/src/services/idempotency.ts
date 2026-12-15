import { prisma, type Prisma } from "@pulsequeue/database";

export interface IdempotentResult<T> {
  replayed: boolean;
  data: T;
}

/**
 * Executa uma operação protegida por chave de idempotência transacional no PostgreSQL.
 * Protege contra requisições concorrentes utilizando restrição UNIQUE (project_id, scope, key).
 */
export async function executeIdempotent<T>(params: {
  projectId: string;
  scope: string;
  key?: string;
  ttlMs?: number;
  handler: (tx: Prisma.TransactionClient) => Promise<T>;
}): Promise<IdempotentResult<T>> {
  if (!params.key) {
    const data = await prisma.$transaction((tx) => params.handler(tx));
    return { replayed: false, data };
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + (params.ttlMs ?? 24 * 3600 * 1000));

  try {
    return await prisma.$transaction(async (tx) => {
      // Remove chave expirada antes da inserção atômica
      await tx.idempotencyKey.deleteMany({
        where: {
          projectId: params.projectId,
          scope: params.scope,
          key: params.key!,
          expiresAt: { lte: now },
        },
      });

      const existing = await tx.idempotencyKey.findUnique({
        where: {
          projectId_scope_key: {
            projectId: params.projectId,
            scope: params.scope,
            key: params.key!,
          },
        },
      });

      if (existing && existing.expiresAt > now) {
        return { replayed: true, data: existing.responseBody as T };
      }

      const data = await params.handler(tx);

      await tx.idempotencyKey.create({
        data: {
          projectId: params.projectId,
          scope: params.scope,
          key: params.key!,
          responseBody: data as unknown as Prisma.InputJsonValue,
          expiresAt,
        },
      });

      return { replayed: false, data };
    });
  } catch (error) {
    const prismaError = error as { code?: string };
    if (prismaError.code === "P2002") {
      const existing = await prisma.idempotencyKey.findUnique({
        where: {
          projectId_scope_key: {
            projectId: params.projectId,
            scope: params.scope,
            key: params.key,
          },
        },
      });
      if (existing) {
        return { replayed: true, data: existing.responseBody as T };
      }
    }
    throw error;
  }
}
