import { describe, expect, it } from "vitest";
import { loadServerEnv } from "../../config/src/env.js";
import { computeExponentialBackoffMs } from "../src/backoff.js";
import { createQueueSchema, enqueueJobSchema } from "../src/schemas.js";

describe("Fundação PulseQueue — regras compartilhadas", () => {
  it("calcula backoff exponencial respeitando o limite máximo", () => {
    const policy = {
      maxAttempts: 5,
      initialDelayMs: 2000,
      multiplier: 2,
      maxDelayMs: 10000,
    };

    expect(computeExponentialBackoffMs(1, policy)).toBe(2000);
    expect(computeExponentialBackoffMs(2, policy)).toBe(4000);
    expect(computeExponentialBackoffMs(3, policy)).toBe(8000);
    expect(computeExponentialBackoffMs(4, policy)).toBe(10000);
  });

  it("valida criação de fila e rejeita slug inválido", () => {
    const valid = createQueueSchema.safeParse({
      projectId: "11111111-1111-4111-8111-111111111111",
      name: "Email Notifications",
      slug: "email-notifications",
      concurrency: 10,
    });
    expect(valid.success).toBe(true);

    const invalid = createQueueSchema.safeParse({
      projectId: "11111111-1111-4111-8111-111111111111",
      name: "Email",
      slug: "Email_Invalido!",
    });
    expect(invalid.success).toBe(false);
  });

  it("valida enfileiramento de job com prioridade e chave de idempotência", () => {
    const parsed = enqueueJobSchema.safeParse({
      queueId: "22222222-2222-4222-8222-222222222222",
      name: "send-email",
      payload: { to: "cliente@exemplo.com.br" },
      priority: 1,
      idempotencyKey: "idem_order_123",
    });
    expect(parsed.success).toBe(true);
  });

  it("carrega variáveis de ambiente com valores padrão válidos", () => {
    const env = loadServerEnv({});
    expect(env.API_PORT).toBe(3333);
    expect(env.REDIS_PORT).toBe(6379);
    expect(env.WORKER_CONCURRENCY).toBe(5);
  });
});
