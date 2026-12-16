import { prisma, type Prisma } from "@pulsequeue/database";
import {
  computeExponentialBackoffMs,
  createLogger,
  decryptSecret,
} from "@pulsequeue/shared";
import {
  HttpNotificationAdapter,
  SmtpEmailAdapter,
  type NotificationDispatchInput,
} from "./adapters/email-adapter.js";
import {
  deliverWebhook,
  type WebhookDeliveryRequest,
  type WebhookDeliveryResult,
} from "./adapters/webhook-adapter.js";

const logger = createLogger("worker");

export type ProcessorMode = "standard" | "webhook" | "notification";

export interface BullJobLike {
  id?: string | number;
  name: string;
  attemptsMade: number;
  opts?: {
    attempts?: number;
  };
  data: {
    jobDbId?: string;
    projectId?: string;
    queueSlug?: string;
    payload?: Record<string, unknown>;
    correlationId?: string;
  };
}

export interface ProcessorDeps {
  db: typeof prisma;
  jwtSecret: string;
  webhookEncryptionKey?: string;
  deliverWebhookFn: (req: WebhookDeliveryRequest) => Promise<WebhookDeliveryResult>;
  emailAdapter: SmtpEmailAdapter;
  httpAdapter: HttpNotificationAdapter;
}

export function createDefaultProcessorDeps(
  jwtSecret: string,
  webhookEncryptionKey?: string
): ProcessorDeps {
  return {
    db: prisma,
    jwtSecret,
    webhookEncryptionKey: webhookEncryptionKey ?? jwtSecret,
    deliverWebhookFn: deliverWebhook,
    emailAdapter: new SmtpEmailAdapter({
      host: process.env.SMTP_HOST,
      port: process.env.SMTP_PORT ? Number(process.env.SMTP_PORT) : 587,
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
      from: process.env.SMTP_FROM ?? "noreply@pulsequeue.local",
    }),
    httpAdapter: new HttpNotificationAdapter(),
  };
}

/**
 * Despacha o processamento exclusivamente pelo modo da fila (standard, webhook ou notification),
 * nunca confiando no prefixo `job.name` definido pelo cliente (mitiga PQ-AUD-01).
 */
export async function processQueueJob(
  job: BullJobLike,
  deps: ProcessorDeps,
  mode: ProcessorMode = "standard"
): Promise<Record<string, unknown>> {
  const correlationId = job.data.correlationId ?? String(job.id ?? "unknown");
  const payload = job.data.payload ?? {};

  if (mode === "webhook") {
    return handleWebhookJob(job, deps, correlationId, payload);
  }

  if (mode === "notification") {
    return handleNotificationJob(job, deps, correlationId, payload);
  }

  return handleStandardJob(job, deps, correlationId, payload);
}

async function handleWebhookJob(
  job: BullJobLike,
  deps: ProcessorDeps,
  correlationId: string,
  payload: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const projectId = job.data.projectId;
  if (!projectId) {
    return { skipped: true, reason: "missing_project_id" };
  }

  const deliveryId = String(payload.deliveryId ?? job.data.jobDbId ?? "");
  const endpointId = String(payload.endpointId ?? "");
  const eventType = String(payload.eventType ?? job.name.replace(/^webhook:/, ""));
  const attemptNumber = job.attemptsMade + 1;
  const maxAttempts = job.opts?.attempts ?? 5;

  // Isolamento multi-tenant obrigatório: delivery e endpoint devem pertencer ao mesmo projectId
  const delivery = await deps.db.webhookDelivery.findFirst({
    where: {
      id: deliveryId,
      endpointId,
      endpoint: {
        projectId,
        deletedAt: null,
      },
    },
    include: {
      endpoint: true,
    },
  });

  if (!delivery) {
    logger.warn("Entrega de webhook ignorada por violação ou ausência de escopo de projeto", {
      correlationId,
      projectId,
      meta: { deliveryId, endpointId },
    });
    return { skipped: true, reason: "delivery_not_found_in_project" };
  }

  const endpoint = delivery.endpoint;
  if (!endpoint.isActive || endpoint.deletedAt) {
    await deps.db.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "FAILED",
        attempt: attemptNumber,
        errorMessage: "Endpoint inativo ou removido.",
      },
    });
    return { skipped: true, reason: "endpoint_inactive" };
  }

  const encKey = deps.webhookEncryptionKey ?? deps.jwtSecret;
  let rawSecret: string;
  try {
    rawSecret = decryptSecret(endpoint.secretEnc, encKey);
  } catch {
    // Fallback controlado caso existam registros legados criptografados com jwtSecret antes da migração HKDF
    rawSecret = decryptSecret(endpoint.secretEnc, deps.jwtSecret);
  }

  const result = await deps.deliverWebhookFn({
    url: endpoint.url,
    secret: rawSecret,
    eventType,
    deliveryId: delivery.id,
    correlationId,
    payload: payload.body ?? payload,
    timeoutMs: endpoint.timeoutMs,
  });

  if (result.ok) {
    await deps.db.webhookDelivery.update({
      where: { id: delivery.id },
      data: {
        status: "SUCCESS",
        httpStatus: result.httpStatus,
        responseBody: result.responseBody,
        durationMs: result.durationMs,
        attempt: attemptNumber,
        errorMessage: null,
        deliveredAt: new Date(),
      },
    });
    return { delivered: true, httpStatus: result.httpStatus, durationMs: result.durationMs };
  }

  const willRetry = attemptNumber < maxAttempts;
  await deps.db.webhookDelivery.update({
    where: { id: delivery.id },
    data: {
      status: willRetry ? "PENDING" : "FAILED",
      httpStatus: result.httpStatus,
      responseBody: result.responseBody,
      durationMs: result.durationMs,
      attempt: attemptNumber,
      errorMessage: result.errorMessage,
    },
  });

  throw new Error(result.errorMessage ?? "Falha ao entregar webhook.");
}

async function handleNotificationJob(
  job: BullJobLike,
  deps: ProcessorDeps,
  correlationId: string,
  payload: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const projectId = job.data.projectId;
  if (!projectId) {
    return { skipped: true, reason: "missing_project_id" };
  }

  const notificationId = String(payload.notificationId ?? job.data.jobDbId ?? "");

  // Isolamento multi-tenant obrigatório: a notificação deve pertencer ao projectId do job
  const existingNotification = await deps.db.notificationEvent.findFirst({
    where: { id: notificationId, projectId },
  });
  if (!existingNotification) {
    logger.warn("Notificação ignorada por violação ou ausência de escopo de projeto", {
      correlationId,
      projectId,
      meta: { notificationId },
    });
    return { skipped: true, reason: "notification_not_found_in_project" };
  }

  const channel = existingNotification.channel as NotificationDispatchInput["channel"];
  const input: NotificationDispatchInput = {
    notificationId: existingNotification.id,
    channel,
    recipient: existingNotification.recipient,
    subject: existingNotification.subject,
    payload: (existingNotification.payload as Record<string, unknown>) ?? {},
    correlationId,
  };

  try {
    const dispatchResult =
      channel === "EMAIL"
        ? await deps.emailAdapter.send(input)
        : await deps.httpAdapter.send(input);

    await deps.db.notificationEvent.updateMany({
      where: { id: existingNotification.id, projectId },
      data: {
        status: "SENT",
        sentAt: new Date(),
        errorMessage: null,
      },
    });

    return {
      notificationId: existingNotification.id,
      provider: dispatchResult.provider,
      durationMs: dispatchResult.durationMs,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : "Erro ao processar notificação.";
    await deps.db.notificationEvent.updateMany({
      where: { id: existingNotification.id, projectId },
      data: {
        status: "FAILED",
        errorMessage,
      },
    });
    throw err;
  }
}

async function handleStandardJob(
  job: BullJobLike,
  deps: ProcessorDeps,
  correlationId: string,
  payload: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const jobDbId = job.data.jobDbId;
  const startedAt = new Date();
  const attemptNumber = job.attemptsMade + 1;

  const dbJob = jobDbId
    ? await deps.db.job.findUnique({
        where: { id: jobDbId },
        include: { queue: true },
      })
    : null;

  // Respeita cancelamento manual ou exclusão lógica da fila antes de executar (PQ-AUD-08)
  if (dbJob && (dbJob.status === "CANCELLED" || Boolean(dbJob.queue?.deletedAt))) {
    logger.info("Job ignorado pois foi cancelado ou pertence a fila removida", {
      correlationId,
      jobId: dbJob.id,
      queueId: dbJob.queueId,
      projectId: dbJob.queue.projectId,
      meta: { status: dbJob.status },
    });
    return { skipped: true, reason: "job_cancelled" };
  }

  // Isolamento multi-tenant defensivo caso projectId esteja presente nos metadados do BullMQ
  if (dbJob && job.data.projectId && dbJob.queue.projectId !== job.data.projectId) {
    logger.warn("Job ignorado por divergência de projectId entre BullMQ e PostgreSQL", {
      correlationId,
      jobId: dbJob.id,
      projectId: job.data.projectId,
    });
    return { skipped: true, reason: "project_mismatch" };
  }

  const maxAttempts = dbJob?.maxAttempts ?? job.opts?.attempts ?? 3;
  const retryPolicy = dbJob?.queue
    ? {
        maxAttempts,
        initialDelayMs: dbJob.queue.initialDelayMs,
        multiplier: dbJob.queue.backoffMult,
        maxDelayMs: dbJob.queue.maxDelayMs,
      }
    : {
        maxAttempts,
        initialDelayMs: 1000,
        multiplier: 2,
        maxDelayMs: 60000,
      };

  if (dbJob) {
    await deps.db.job.update({
      where: { id: dbJob.id },
      data: {
        status: "ACTIVE",
        attempts: attemptNumber,
        processedAt: startedAt,
      },
    });
  }

  logger.info("Executando job da fila", {
    correlationId,
    jobId: dbJob?.id ?? String(job.id ?? ""),
    queueId: dbJob?.queueId,
    projectId: dbJob?.queue.projectId ?? job.data.projectId,
    meta: { name: job.name, attemptNumber, maxAttempts },
  });

  try {
    const result = await executeJobPayload(job.name, payload, attemptNumber);
    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();

    if (dbJob) {
      await deps.db.$transaction([
        deps.db.jobAttempt.create({
          data: {
            jobId: dbJob.id,
            attemptNum: attemptNumber,
            status: "COMPLETED",
            startedAt,
            finishedAt,
            durationMs,
          },
        }),
        deps.db.job.update({
          where: { id: dbJob.id },
          data: {
            status: "COMPLETED",
            result: result as Prisma.InputJsonValue,
            errorMessage: null,
            durationMs,
            completedAt: finishedAt,
          },
        }),
      ]);
    }

    return result;
  } catch (err) {
    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    const errorMessage = err instanceof Error ? err.message : "Erro inesperado na execução do job.";
    const isExhausted = attemptNumber >= maxAttempts;
    const nextBackoffMs = computeExponentialBackoffMs(attemptNumber, retryPolicy);

    if (dbJob) {
      const attemptLogEntry = {
        attemptNum: attemptNumber,
        timestamp: finishedAt.toISOString(),
        durationMs,
        error: errorMessage,
        action: isExhausted
          ? "Encaminhado para Dead Letter Queue"
          : `Retry agendado em ${nextBackoffMs}ms`,
      };

      const txOps: Prisma.PrismaPromise<unknown>[] = [
        deps.db.jobAttempt.create({
          data: {
            jobId: dbJob.id,
            attemptNum: attemptNumber,
            status: "FAILED",
            startedAt,
            finishedAt,
            durationMs,
            errorMessage,
          },
        }),
        deps.db.job.update({
          where: { id: dbJob.id },
          data: {
            status: isExhausted ? "FAILED" : "WAITING_RETRY",
            errorMessage,
            durationMs,
          },
        }),
      ];

      if (isExhausted) {
        txOps.push(
          deps.db.deadLetterJob.upsert({
            where: { originalJobId: dbJob.id },
            update: {
              failureReason: errorMessage,
              attempts: attemptNumber,
              attemptLogs: [attemptLogEntry] as Prisma.InputJsonValue,
              reprocessedAt: null,
            },
            create: {
              queueId: dbJob.queueId,
              originalJobId: dbJob.id,
              name: dbJob.name,
              payload: dbJob.payload as Prisma.InputJsonValue,
              failureReason: errorMessage,
              attempts: attemptNumber,
              attemptLogs: [attemptLogEntry] as Prisma.InputJsonValue,
            },
          })
        );
      }

      await deps.db.$transaction(txOps);
    }

    logger.error("Falha ao processar job", {
      correlationId,
      jobId: dbJob?.id ?? String(job.id ?? ""),
      queueId: dbJob?.queueId,
      projectId: dbJob?.queue.projectId ?? job.data.projectId,
      meta: { attemptNumber, maxAttempts, isExhausted, nextBackoffMs, errorMessage },
    });

    throw err;
  }
}

async function executeJobPayload(
  jobName: string,
  payload: Record<string, unknown>,
  attemptNumber: number
): Promise<Record<string, unknown>> {
  if (payload.simulateFailure === true) {
    const reason =
      typeof payload.failureReason === "string"
        ? payload.failureReason
        : "Falha simulada pelo payload do job.";
    throw new Error(reason);
  }

  if (typeof payload.failUntilAttempt === "number" && attemptNumber < payload.failUntilAttempt) {
    throw new Error(`Falha transitória na tentativa ${attemptNumber}.`);
  }

  if (typeof payload.delayExecutionMs === "number" && payload.delayExecutionMs > 0) {
    const bounded = Math.min(payload.delayExecutionMs, 2000);
    await new Promise((resolve) => setTimeout(resolve, bounded));
  }

  return {
    status: "ok",
    jobName,
    attemptNumber,
    processedAt: new Date().toISOString(),
  };
}
