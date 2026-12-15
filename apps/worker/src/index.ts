import { loadServerEnv } from "@pulsequeue/config";
import { prisma } from "@pulsequeue/database";
import { createLogger } from "@pulsequeue/shared";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { createDefaultProcessorDeps, processQueueJob } from "./processor.js";

const logger = createLogger("worker");

const INTERNAL_QUEUE_SLUGS = [
  "webhook-deliveries",
  "email-notifications",
  "whatsapp-messages",
  "notification-http",
];

function buildQueueKey(projectId: string, queueSlug: string): string {
  return `pq_${projectId.slice(0, 8)}_${queueSlug}`;
}

async function startWorker() {
  const env = loadServerEnv();
  const connection = new Redis({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null,
  });

  const deps = createDefaultProcessorDeps(env.JWT_SECRET);
  const activeWorkers = new Map<string, Worker>();

  const ensureWorker = (queueKey: string, concurrency: number) => {
    if (activeWorkers.has(queueKey)) return;

    const worker = new Worker(
      queueKey,
      async (job) => processQueueJob(job, deps),
      {
        connection,
        concurrency: Math.max(1, concurrency),
      }
    );

    worker.on("completed", (job) => {
      logger.info("Job concluído", {
        jobId: String(job.id ?? ""),
        meta: { queueKey, name: job.name },
      });
    });

    worker.on("failed", (job, err) => {
      logger.error("Job falhou na tentativa", {
        jobId: String(job?.id ?? ""),
        meta: { queueKey, name: job?.name, error: err.message },
      });
    });

    activeWorkers.set(queueKey, worker);
    logger.info("Consumidor registrado para fila", {
      meta: { queueKey, concurrency },
    });
  };

  const syncQueues = async () => {
    try {
      const [queues, projects] = await Promise.all([
        prisma.queue.findMany({
          where: { deletedAt: null, status: "ACTIVE" },
          select: { projectId: true, slug: true, concurrency: true },
        }),
        prisma.project.findMany({
          where: { deletedAt: null },
          select: { id: true },
        }),
      ]);

      for (const q of queues) {
        ensureWorker(buildQueueKey(q.projectId, q.slug), q.concurrency || env.WORKER_CONCURRENCY);
      }

      for (const p of projects) {
        for (const slug of INTERNAL_QUEUE_SLUGS) {
          ensureWorker(buildQueueKey(p.id, slug), env.WORKER_CONCURRENCY);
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
