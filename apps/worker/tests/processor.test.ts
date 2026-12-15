import { describe, expect, it, vi } from "vitest";
import { verifyWebhookSignature } from "@pulsequeue/shared";
import { HttpNotificationAdapter, SmtpEmailAdapter } from "../src/adapters/email-adapter.js";
import { deliverWebhook } from "../src/adapters/webhook-adapter.js";
import { processQueueJob, type ProcessorDeps } from "../src/processor.js";

function createMockDb(maxAttempts = 3) {
  const jobRecord = {
    id: "job-uuid-1",
    queueId: "queue-uuid-1",
    name: "send-email",
    payload: { orderId: "ord_1" },
    maxAttempts,
    queue: {
      id: "queue-uuid-1",
      projectId: "project-uuid-1",
      initialDelayMs: 1000,
      backoffMult: 2,
      maxDelayMs: 60000,
    },
  };

  return {
    job: {
      findUnique: vi.fn().mockResolvedValue(jobRecord),
      update: vi.fn().mockResolvedValue(jobRecord),
    },
    jobAttempt: {
      create: vi.fn().mockResolvedValue({ id: "att-1" }),
    },
    deadLetterJob: {
      upsert: vi.fn().mockResolvedValue({ id: "dlq-1" }),
    },
    $transaction: vi.fn(async (ops: unknown[]) => ops),
  };
}

describe("Worker — Motor de processamento, retries, DLQ e adaptadores", () => {
  it("processa job com sucesso e registra tentativa COMPLETED", async () => {
    const db = createMockDb(3);
    const deps: ProcessorDeps = {
      db: db as unknown as ProcessorDeps["db"],
      jwtSecret: "secret-32-chars-minimum-for-worker-test",
      deliverWebhookFn: deliverWebhook,
      emailAdapter: new SmtpEmailAdapter({ from: "noreply@pulsequeue.local" }),
      httpAdapter: new HttpNotificationAdapter(),
    };

    const result = await processQueueJob(
      {
        id: "bull-1",
        name: "send-email",
        attemptsMade: 0,
        data: { jobDbId: "job-uuid-1", payload: { orderId: "ord_1" }, correlationId: "corr-1" },
      },
      deps
    );

    expect(result.status).toBe("ok");
    expect(db.job.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "COMPLETED" }),
      })
    );
    expect(db.deadLetterJob.upsert).not.toHaveBeenCalled();
  });

  it("marca job como WAITING_RETRY quando falha mas ainda possui tentativas restantes", async () => {
    const db = createMockDb(3);
    const deps: ProcessorDeps = {
      db: db as unknown as ProcessorDeps["db"],
      jwtSecret: "secret-32-chars-minimum-for-worker-test",
      deliverWebhookFn: deliverWebhook,
      emailAdapter: new SmtpEmailAdapter({ from: "noreply@pulsequeue.local" }),
      httpAdapter: new HttpNotificationAdapter(),
    };

    await expect(
      processQueueJob(
        {
          id: "bull-2",
          name: "sync-order",
          attemptsMade: 0,
          data: {
            jobDbId: "job-uuid-1",
            payload: { simulateFailure: true, failureReason: "Erro temporário 503" },
            correlationId: "corr-2",
          },
        },
        deps
      )
    ).rejects.toThrow("Erro temporário 503");

    expect(db.job.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "WAITING_RETRY" }),
      })
    );
    expect(db.deadLetterJob.upsert).not.toHaveBeenCalled();
  });

  it("encaminha job para Dead Letter Queue quando esgota todas as tentativas", async () => {
    const db = createMockDb(3);
    const deps: ProcessorDeps = {
      db: db as unknown as ProcessorDeps["db"],
      jwtSecret: "secret-32-chars-minimum-for-worker-test",
      deliverWebhookFn: deliverWebhook,
      emailAdapter: new SmtpEmailAdapter({ from: "noreply@pulsequeue.local" }),
      httpAdapter: new HttpNotificationAdapter(),
    };

    await expect(
      processQueueJob(
        {
          id: "bull-3",
          name: "notify-crm",
          attemptsMade: 2,
          data: {
            jobDbId: "job-uuid-1",
            payload: { simulateFailure: true, failureReason: "Timeout definitivo" },
            correlationId: "corr-3",
          },
        },
        deps
      )
    ).rejects.toThrow("Timeout definitivo");

    expect(db.job.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      })
    );
    expect(db.deadLetterJob.upsert).toHaveBeenCalledTimes(1);
  });

  it("entrega webhook com cabeçalhos HMAC-SHA256 verificáveis e trata erros HTTP", async () => {
    let capturedBody = "";
    let capturedHeaders: Record<string, string> = {};

    const safeDns = vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]);
    const mockFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response('{"ok":true}', { status: 200 });
    });

    const result = await deliverWebhook(
      {
        url: "https://destino.exemplo.com/webhook",
        secret: "whsec_worker_test_key",
        eventType: "payment.confirmed",
        deliveryId: "del-1",
        correlationId: "corr-wh-1",
        payload: { orderId: "ord_99" },
        timeoutMs: 3000,
      },
      mockFetch,
      safeDns
    );

    expect(result.ok).toBe(true);
    expect(result.httpStatus).toBe(200);
    expect(capturedHeaders["X-Correlation-Id"]).toBe("corr-wh-1");
    expect(
      verifyWebhookSignature({
        payload: capturedBody,
        secret: "whsec_worker_test_key",
        signatureHeader: capturedHeaders["X-PulseQueue-Signature"] ?? "",
      }).valid
    ).toBe(true);

    const failFetch = vi.fn(async () => new Response("Internal Error", { status: 500 }));
    const failResult = await deliverWebhook(
      {
        url: "https://destino.exemplo.com/webhook",
        secret: "whsec_worker_test_key",
        eventType: "payment.confirmed",
        deliveryId: "del-2",
        correlationId: "corr-wh-2",
        payload: {},
        timeoutMs: 3000,
      },
      failFetch,
      safeDns
    );
    expect(failResult.ok).toBe(false);
    expect(failResult.httpStatus).toBe(500);
  });

  it("valida destinatário no SmtpEmailAdapter e envia notificação válida", async () => {
    const smtp = new SmtpEmailAdapter({ from: "noreply@pulsequeue.local" });
    const ok = await smtp.send({
      notificationId: "notif-1",
      channel: "EMAIL",
      recipient: "usuario@exemplo.com.br",
      subject: "Pedido confirmado",
      payload: { orderId: "ord_1" },
      correlationId: "corr-email-1",
    });
    expect(ok.delivered).toBe(true);

    await expect(
      smtp.send({
        notificationId: "notif-2",
        channel: "EMAIL",
        recipient: "destinatario-invalido",
        payload: {},
        correlationId: "corr-email-2",
      })
    ).rejects.toThrow("Destinatário de e-mail inválido.");
  });
});
