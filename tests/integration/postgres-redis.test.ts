import { describe, expect, it } from "vitest";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { PrismaClient } from "@prisma/client";

const runIntegration = process.env.RUN_INTEGRATION_TESTS === "true";

describe.skipIf(!runIntegration)(
  "Integração real com PostgreSQL e Redis (BullMQ + Idempotência)",
  () => {
    it("enfileira e consome um job real no Redis via BullMQ", async () => {
      const connection = new Redis({
        host: process.env.REDIS_HOST ?? "localhost",
        port: Number(process.env.REDIS_PORT ?? 6379),
        maxRetriesPerRequest: null,
      });
      const queueName = `pq_int_${Date.now()}`;
      const queue = new Queue(queueName, { connection });

      let processedPayload: unknown = null;
      const worker = new Worker(
        queueName,
        async (job) => {
          processedPayload = job.data;
          return { ok: true };
        },
        { connection }
      );

      await queue.add("integration-job", { orderId: "ord_int_1" });

      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Timeout aguardando worker")), 8000);
        worker.on("completed", () => {
          clearTimeout(timeout);
          resolve();
        });
      });

      expect(processedPayload).toEqual({ orderId: "ord_int_1" });
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
      await connection.quit();
    });

    it("garante unicidade concorrente de chave de idempotência no PostgreSQL", async () => {
      const prisma = new PrismaClient();
      const projects = await prisma.project.findMany({ take: 1 });
      if (projects.length === 0) {
        await prisma.$disconnect();
        return;
      }

      const projectId = projects[0]!.id;
      const key = `int-idem-${Date.now()}`;
      const expiresAt = new Date(Date.now() + 60000);

      const results = await Promise.allSettled([
        prisma.idempotencyKey.create({
          data: { projectId, scope: "jobs:create", key, expiresAt },
        }),
        prisma.idempotencyKey.create({
          data: { projectId, scope: "jobs:create", key, expiresAt },
        }),
      ]);

      const fulfilled = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected");

      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);

      await prisma.idempotencyKey.deleteMany({ where: { projectId, key } });
      await prisma.$disconnect();
    });
  }
);
