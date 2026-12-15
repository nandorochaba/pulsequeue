import type { ServerEnv } from "@pulsequeue/config";
import { Queue } from "bullmq";
import { Redis } from "ioredis";

export interface QueueEnqueueInput {
  projectId: string;
  queueSlug: string;
  jobDbId: string;
  name: string;
  payload: Record<string, unknown>;
  priority: number;
  delayMs: number;
  maxAttempts: number;
  initialDelayMs: number;
  correlationId: string;
}

export class QueueManager {
  private readonly queues = new Map<string, Queue>();
  private connection: Redis | null = null;

  constructor(private readonly env: ServerEnv) {}

  private getConnection(): Redis {
    if (!this.connection) {
      this.connection = new Redis({
        host: this.env.REDIS_HOST,
        port: this.env.REDIS_PORT,
        password: this.env.REDIS_PASSWORD || undefined,
        maxRetriesPerRequest: null,
        lazyConnect: true,
      });
    }
    return this.connection;
  }

  private getBullQueue(queueKey: string): Queue {
    let q = this.queues.get(queueKey);
    if (!q) {
      q = new Queue(queueKey, {
        connection: this.getConnection(),
      });
      this.queues.set(queueKey, q);
    }
    return q;
  }

  buildQueueKey(projectId: string, queueSlug: string): string {
    return `pq_${projectId.slice(0, 8)}_${queueSlug}`;
  }

  async enqueue(input: QueueEnqueueInput): Promise<string | null> {
    if (this.env.NODE_ENV === "test") {
      return `bull_test_${input.jobDbId.slice(0, 8)}`;
    }
    const queueKey = this.buildQueueKey(input.projectId, input.queueSlug);
    const queue = this.getBullQueue(queueKey);
    const bullJob = await queue.add(
      input.name,
      {
        jobDbId: input.jobDbId,
        projectId: input.projectId,
        queueSlug: input.queueSlug,
        payload: input.payload,
        correlationId: input.correlationId,
      },
      {
        jobId: input.jobDbId,
        priority: input.priority,
        delay: input.delayMs > 0 ? input.delayMs : undefined,
        attempts: input.maxAttempts,
        backoff: {
          type: "exponential",
          delay: input.initialDelayMs,
        },
        removeOnComplete: 500,
        removeOnFail: 1000,
      }
    );
    return bullJob.id ?? null;
  }

  async pause(projectId: string, queueSlug: string): Promise<void> {
    if (this.env.NODE_ENV === "test") return;
    await this.getBullQueue(this.buildQueueKey(projectId, queueSlug)).pause();
  }

  async resume(projectId: string, queueSlug: string): Promise<void> {
    if (this.env.NODE_ENV === "test") return;
    await this.getBullQueue(this.buildQueueKey(projectId, queueSlug)).resume();
  }

  async clean(projectId: string, queueSlug: string): Promise<void> {
    if (this.env.NODE_ENV === "test") return;
    const q = this.getBullQueue(this.buildQueueKey(projectId, queueSlug));
    await q.clean(0, 1000, "completed");
    await q.clean(0, 1000, "failed");
  }

  async close(): Promise<void> {
    for (const q of this.queues.values()) {
      await q.close();
    }
    this.queues.clear();
    if (this.connection) {
      await this.connection.quit().catch(() => {});
      this.connection = null;
    }
  }
}
