import { loadServerEnv } from "@pulsequeue/config";
import { prisma } from "@pulsequeue/database";
import { createLogger } from "@pulsequeue/shared";
import { Worker, type Job } from "bullmq";
import { Redis } from "ioredis";

const logger = createLogger("worker");

export async function processSystemJob(job: Job): Promise<Record<string, unknown>> {
  const correlationId =
    typeof job.data?.correlationId === "string" ? job.data.correlationId : String(job.id ?? "unknown");

  logger.info("Processando job no worker", {
    correlationId,
    jobId: String(job.id ?? ""),
    meta: { name: job.name, attempt: job.attemptsMade + 1 },
  });

  return {
    processedAt: new Date().toISOString(),
    jobName: job.name,
  };
}

async function startWorker() {
  const env = loadServerEnv();
  const connection = new Redis({
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    password: env.REDIS_PASSWORD || undefined,
    maxRetriesPerRequest: null,
  });

  const worker = new Worker("pulsequeue-default", processSystemJob, {
    connection,
    concurrency: env.WORKER_CONCURRENCY,
  });

  worker.on("completed", (job) => {
    logger.info("Job concluído", { jobId: String(job.id ?? ""), meta: { name: job.name } });
  });

  worker.on("failed", (job, err) => {
    logger.error("Job falhou", {
      jobId: String(job?.id ?? ""),
      meta: { name: job?.name, error: err.message },
    });
  });

  const shutdown = async (signal: string) => {
    logger.info(`Recebido ${signal}, encerrando worker`, {});
    await worker.close();
    await connection.quit();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  logger.info("PulseQueue Worker inicializado", {
    meta: { concurrency: env.WORKER_CONCURRENCY, redisHost: env.REDIS_HOST },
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
