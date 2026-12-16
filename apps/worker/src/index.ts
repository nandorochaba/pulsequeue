import { loadServerEnv, resolveWebhookEncryptionKey } from "@pulsequeue/config";
import { prisma } from "@pulsequeue/database";
import { createLogger } from "@pulsequeue/shared";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { createDefaultProcessorDeps, processQueueJob, type ProcessorMode } from "./processor.js";

const logger = createLogger("worker");

const INTERNAL_QUEUES: Array<{ slug: string; mode: ProcessorMode }> = [
  { slug: "webhook-deliveries", mode: "webhook" },
  { slug: "email-notifications", mode: "notification" },
  { slug: "whatsapp-messages", mode: "notification" },
  { slug: "notification-http", mode: "notification" },
];

export function buildUserQueueKey(projectId: string, queueSlug: string): string {
  return `pq_user_${projectId}_${queueSlug}`;
}

export function buildInternalQueueKey(projectId: string, internalSlug: string): string {
  return `pq_sys_${projectId}_${internalSlug}`;
}

async function startWorker() {
  const env = loadServerEnv();
  const connection = new Redis({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null,
  });

  const deps = createDefaultProcessorDeps(env.JWT_SECRET, resolveWebhookEncryptionKey(env));
  const activeWorkers = new Map<string, Worker>();

  const ensureWorker = (queueKey: string, concurrency: number, mode: ProcessorMode) => {
    if (activeWorkers.has(queueKey)) return;

    const worker = new Worker(
      queueKey,
      async (job) => processQueueJob(job, deps, mode),
      {
        connection,
        concurrency: Math.max(1, concurrency),
      }
    );

    worker.on("completed", (job) => {
      logger.info("Job concluído", {
        jobId: String(job.id ?? ""),
        meta: { queueKey, mode, name: job.name },
      });
    });

    worker.on("failed", (job, err) => {
      logger.error("Job falhou na tentativa", {
        jobId: String(job?.id ?? ""),
        meta: { queueKey, mode, name: job?.name, error: err.message },
      });
    });

    activeWorkers.set(queueKey, worker);
    logger.info("Consumidor registrado para fila", {
      meta: { queueKey, mode, concurrency },
    });
  };

  const syncQueues = async () => {
    try {
      const [queues, projects] = await Promise.all([
        prisma.queue.findMany({
          where: { deletedAt: null, status: "ACTIVE", project: { deletedAt: null } },
          select: { projectId: true, slug: true, concurrency: true },
        }),
        prisma.project.findMany({
          where: { deletedAt: null, organization: { deletedAt: null } },
          select: { id: true },
        }),
      ]);

      const expectedKeys = new Set<string>();

      for (const q of queues) {
        const key = buildUserQueueKey(q.projectId, q.slug);
        expectedKeys.add(key);
        ensureWorker(key, q.concurrency || env.WORKER_CONCURRENCY, "standard");
      }

      for (const p of projects) {
        for (const internal of INTERNAL_QUEUES) {
          const key = buildInternalQueueKey(p.id, internal.slug);
          expectedKeys.add(key);
          ensureWorker(key, env.WORKER_CONCURRENCY, internal.mode);
        }
      }

      // Encerra e remove workers órfãos de filas pausadas/removidas ou projetos excluídos (PQ-AUD-03)
      for (const [key, worker] of activeWorkers.entries()) {
        if (!expectedKeys.has(key)) {
          activeWorkers.delete(key);
          await worker.close().catch(() => {});
          logger.info("Consumidor órfão encerrado", { meta: { queueKey: key } });
        }
      }
    } catch (error) {
      logger.error("Erro ao sincronizar filas ativas do banco", {
        meta: { error: error instanceof Error ? error.message : String(error) },
      });
    }
  };

  await syncQueues();
  const syncTimer = setInterval(() => void syncQueues(), 10000);

  const shutdown = async (signal: string) => {
    logger.info(`Recebido ${signal}, encerrando workers`, {});
    clearInterval(syncTimer);
    await Promise.all([...activeWorkers.values()].map((w) => w.close()));
    await connection.quit();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  logger.info("PulseQueue Worker operacional", {
    meta: {
      registeredQueues: activeWorkers.size,
      defaultConcurrency: env.WORKER_CONCURRENCY,
      redisHost: env.REDIS_HOST,
    },
  });
}

if (process.env.NODE_ENV !== "test") {
  startWorker().catch((error) => {
    logger.error("Falha ao iniciar PulseQueue Worker", {
      meta: { error: error instanceof Error ? error.message : String(error) },
    });
    process.exit(1);
  });
}
