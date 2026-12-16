import type { ServerEnv } from "@pulsequeue/config";
import { Queue } from "bullmq";
import { Redis } from "ioredis";

export type InternalQueueSlug =
  | "webhook-deliveries"
  | "email-notifications"
  | "whatsapp-messages"
  | "notification-http";

export interface QueueEnqueueInput {
  projectId: string;
  queueSlug: string;
  jobDbId: string;
  customBullJobId?: string;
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

  /**
   * Usa o UUID completo do projeto e namespace explícito `pq_user_` para evitar
   * colisão cross-tenant (32-bit prefix) e colisão com filas internas do sistema.
   */
  buildQueueKey(projectId: string, queueSlug: string): string {
    return `pq_user_${projectId}_${queueSlug}`;
  }

  buildInternalQueueKey(projectId: string, internalSlug: InternalQueueSlug): string {
    return `pq_sys_${projectId}_${internalSlug}`;
  }

  private async enqueueToKey(queueKey: string, input: QueueEnqueueInput): Promise<string | null> {
    const bullId = input.customBullJobId ?? input.jobDbId;
    if (this.env.NODE_ENV === "test") {
      return `bull_test_${bullId.slice(0, 8)}`;
    }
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
        jobId: bullId,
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

  async enqueue(input: QueueEnqueueInput): Promise<string | null> {
    const queueKey = this.buildQueueKey(input.projectId, input.queueSlug);
    return this.enqueueToKey(queueKey, input);
  }

  async enqueueInternal(
    input: Omit<QueueEnqueueInput, "queueSlug"> & { queueSlug: InternalQueueSlug }
  ): Promise<string | null> {
    const queueKey = this.buildInternalQueueKey(input.projectId, input.queueSlug);
    return this.enqueueToKey(queueKey, input);
  }

  async removeJob(projectId: string, queueSlug: string, bullJobId: string): Promise<boolean> {
    if (this.env.NODE_ENV === "test") return true;
    const queue = this.getBullQueue(this.buildQueueKey(projectId, queueSlug));
    const existing = await queue.getJob(bullJobId);
    if (!existing) return false;
    await existing.remove().catch(() => {});
    return true;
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
