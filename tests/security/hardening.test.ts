import { describe, expect, it, vi } from "vitest";
import { loadServerEnv, resolveWebhookEncryptionKey } from "@pulsequeue/config";
import {
  assertSafeOutboundUrl,
  assertSyntacticallySafeWebhookUrl,
  createNotificationSchema,
  DUMMY_PASSWORD_HASH,
  enqueueJobSchema,
  isPrivateOrReservedIp,
  readBoundedResponseText,
  redactSensitiveValue,
  registerSchema,
  sanitizeCorrelationId,
  signSessionToken,
  validateSafeJsonPayload,
  verifyPassword,
  verifySessionToken,
} from "@pulsequeue/shared";
import { buildApiServer } from "../../apps/api/src/server.js";
import { QueueManager } from "../../apps/api/src/lib/queue-manager.js";
import {
  checkLoginAllowed,
  clearLoginFailures,
  isSessionTokenRevoked,
  recordLoginFailure,
  consumePasswordResetToken,
  issuePasswordResetToken,
  revokeSessionToken,
} from "../../apps/api/src/lib/auth.js";
import { deliverWebhook } from "../../apps/worker/src/adapters/webhook-adapter.js";
import { HttpNotificationAdapter, SmtpEmailAdapter } from "../../apps/worker/src/adapters/email-adapter.js";
import { processQueueJob, type ProcessorDeps } from "../../apps/worker/src/processor.js";

describe("Regressão de Segurança — Hardening PulseQueue", () => {
  describe("PQ-SEC-001: Proteção contra SSRF em Webhooks e Notificações HTTP", () => {
    const blockedUrls = [
      "http://localhost:3333/health",
      "http://127.0.0.1/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/internal",
      "http://192.168.1.10/router",
      "http://172.16.0.1/service",
      "http://[::1]/loopback",
      "http://[::ffff:127.0.0.1]/mapped",
      "http://postgres:5432/",
      "http://redis:6379/",
      "http://metadata.google.internal/computeMetadata/v1/",
      "file:///etc/passwd",
      "https://user:pass@api.exemplo.com/hook",
      "https://api.exemplo.com:6379/hook",
    ];

    for (const target of blockedUrls) {
      it(`bloqueia destino proibido: ${target}`, async () => {
        await expect(assertSafeOutboundUrl(target)).rejects.toThrow();
      });
    }

    it("detecta IPs privados, link-local, CGNAT e IPv4-mapped IPv6", () => {
      expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
      expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
      expect(isPrivateOrReservedIp("100.64.0.1")).toBe(true);
      expect(isPrivateOrReservedIp("::1")).toBe(true);
      expect(isPrivateOrReservedIp("fc00::1")).toBe(true);
      expect(isPrivateOrReservedIp("::ffff:169.254.169.254")).toBe(true);
      expect(isPrivateOrReservedIp("93.184.216.34")).toBe(false);
    });

    it("bloqueia DNS rebinding quando domínio público resolve para IP privado", async () => {
      const evilDns = vi.fn(async () => [{ address: "169.254.169.254", family: 4 }]);
      await expect(
        assertSafeOutboundUrl("https://rebind.exemplo.com/webhook", { dnsLookupFn: evilDns })
      ).rejects.toThrow(/privado ou reservado/i);
    });

    it("bloqueia redirecionamentos HTTP 302 no deliverWebhook", async () => {
      const safeDns = vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]);
      const redirectFetch = vi.fn(
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest/meta-data/" },
          })
      );

      const res = await deliverWebhook(
        {
          url: "https://webhook.exemplo.com/hook",
          secret: "whsec_redirect_test",
          eventType: "job.completed",
          deliveryId: "del-redirect-1",
          correlationId: "corr-redirect-1",
          payload: { ok: true },
          timeoutMs: 3000,
        },
        redirectFetch,
        safeDns
      );

      expect(res.ok).toBe(false);
      expect(res.errorMessage).toMatch(/redirecionamento/i);
    });

    it("bloqueia SSRF no HttpNotificationAdapter", async () => {
      const adapter = new HttpNotificationAdapter();
      await expect(
        adapter.send({
          notificationId: "n-ssrf",
          channel: "HTTP",
          recipient: "http://169.254.169.254/latest/meta-data/",
          payload: {},
          correlationId: "corr-n-1",
        })
      ).rejects.toThrow();
    });

    it("limita o tamanho máximo de leitura de resposta HTTP", async () => {
      const largeBody = "A".repeat(100_000);
      const res = new Response(largeBody, { status: 200 });
      const bounded = await readBoundedResponseText(res, 1024);
      expect(bounded.length).toBeLessThanOrEqual(1024);
    });
  });

  describe("PQ-SEC-004: Política de senhas, lockout anti-força-bruta e revogação de sessão", () => {
    it("rejeita senhas fracas e aceita senhas fortes no cadastro", () => {
      expect(
        registerSchema.safeParse({
          name: "Usuário",
          email: "teste@exemplo.com.br",
          password: "password123", // sem maiúscula
        }).success
      ).toBe(false);

      expect(
        registerSchema.safeParse({
          name: "Usuário",
          email: "teste@exemplo.com.br",
          password: "PulseQueue@2026",
        }).success
      ).toBe(true);
    });

    it("bloqueia identidade após 5 falhas consecutivas de login e limpa após sucesso", () => {
      const key = `127.0.0.1:bruteforce-${Date.now()}@exemplo.com`;
      for (let i = 0; i < 5; i += 1) {
        expect(checkLoginAllowed(key).allowed).toBe(true);
        recordLoginFailure(key);
      }
      const blocked = checkLoginAllowed(key);
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterSec).toBeGreaterThan(0);

      clearLoginFailures(key);
      expect(checkLoginAllowed(key).allowed).toBe(true);
    });

    it("revoga token JWT após logout e impede reutilização", () => {
      const token = signSessionToken(
        { sub: "u-1", email: "u@exemplo.com", name: "User" },
        "jwt-secret-with-at-least-32-chars-for-tests",
        3600
      );
      expect(isSessionTokenRevoked(token)).toBe(false);
      revokeSessionToken(token);
      expect(isSessionTokenRevoked(token)).toBe(true);
    });
  });

  describe("PQ-SEC-005: Proteção contra Prototype Pollution e Payloads Excessivos", () => {
    it("rejeita chaves __proto__, constructor e prototype em JSON", () => {
      const polluted = JSON.parse('{"__proto__":{"isAdmin":true}}') as Record<string, unknown>;
      expect(validateSafeJsonPayload(polluted).ok).toBe(false);
      expect(validateSafeJsonPayload({ nested: { constructor: { prototype: {} } } }).ok).toBe(false);
    });

    it("rejeita payloads maiores que 64 KB ou com profundidade excessiva", () => {
      const huge = { data: "x".repeat(70_000) };
      expect(validateSafeJsonPayload(huge).ok).toBe(false);

      const deep: Record<string, unknown> = { a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } } };
      expect(validateSafeJsonPayload(deep).ok).toBe(false);

      const valid = enqueueJobSchema.safeParse({
        queueId: "11111111-1111-4111-8111-111111111111",
        name: "send-email",
        payload: { orderId: "ord_1" },
      });
      expect(valid.success).toBe(true);
    });
  });

  describe("PQ-SEC-007 & PQ-SEC-009: Redação de logs e sanitização de x-correlation-id", () => {
    it("mascara segredos, API Keys, segredos HMAC e JWTs em objetos e strings", () => {
      const redacted = redactSensitiveValue({
        password: "PulseQueue@2026",
        authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature",
        note: "chave pq_live_abcd1234_secret999 e whsec_abc123",
        nested: [{ apiKey: "pq_live_xyz", ok: "valor-seguro" }],
      }) as Record<string, unknown>;

      expect(redacted.password).toBe("[REDACTED]");
      expect(redacted.authorization).toBe("[REDACTED]");
      expect(String(redacted.note)).not.toContain("pq_live_");
      expect(String(redacted.note)).not.toContain("whsec_");
      expect(JSON.stringify(redacted)).not.toContain("PulseQueue@2026");
    });

    it("sanitiza x-correlation-id contra log injection", () => {
      expect(sanitizeCorrelationId("valid-corr_123.abc")).toBe("valid-corr_123.abc");
      const safe = sanitizeCorrelationId("evil\r\nFAKE LOG ENTRY");
      expect(safe).not.toContain("\n");
      expect(safe).not.toContain("FAKE");
    });
  });

  describe("PQ-SEC-006: Headers de segurança Helmet e limite de corpo na API", () => {
    it("aplica headers de segurança e bloqueia corpos acima de 128 KB (413)", async () => {
      const app = await buildApiServer(loadServerEnv({ NODE_ENV: "test", REDIS_PORT: "6399" }));

      const infoRes = await app.inject({ method: "GET", url: "/api/v1/info" });
      expect(infoRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(infoRes.headers["content-security-policy"]).toBeDefined();

      const hugeRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        headers: { "content-type": "application/json" },
        payload: JSON.stringify({ email: "a@b.com", password: "x".repeat(150_000) }),
      });
      expect(hugeRes.statusCode).toBe(413);

      await app.close();
    });
  });

  describe("Auditoria Fase 2 — Fail-fast de JWT_SECRET, Reset de Senha e API Keys em rotas admin", () => {
    it("rejeita JWT_SECRET padrão ou curto quando NODE_ENV=production", () => {
      expect(() =>
        loadServerEnv({ NODE_ENV: "production" })
      ).toThrow(/JWT_SECRET/);

      expect(() =>
        loadServerEnv({ NODE_ENV: "production", JWT_SECRET: "curto-demais-12345" })
      ).toThrow(/JWT_SECRET/);

      const okEnv = loadServerEnv({
        NODE_ENV: "production",
        JWT_SECRET: "a".repeat(48),
        REDIS_URL: "redis://:segredo123@redis.internal:6380",
        PORT: "10000",
      });
      expect(okEnv.API_PORT).toBe(10000);
      expect(okEnv.REDIS_HOST).toBe("redis.internal");
      expect(okEnv.REDIS_PORT).toBe(6380);
      expect(okEnv.REDIS_PASSWORD).toBe("segredo123");
    });

    it("garante uso único em tokens de recuperação de senha", async () => {
      const token = await issuePasswordResetToken("11111111-1111-4111-8111-111111111111");
      expect(token.length).toBeGreaterThanOrEqual(64);

      const first = await consumePasswordResetToken(token);
      expect(first).toBe("11111111-1111-4111-8111-111111111111");

      // Segunda utilização do mesmo token deve falhar
      const second = await consumePasswordResetToken(token);
      expect(second).toBeNull();
    });

    it("rejeita token inválido ou senha fraca em /api/v1/auth/reset-password", async () => {
      const app = await buildApiServer(loadServerEnv({ NODE_ENV: "test", REDIS_PORT: "6399" }));

      const weakRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/reset-password",
        payload: { token: "a".repeat(64), newPassword: "fraca" },
      });
      expect(weakRes.statusCode).toBe(400);

      const badTokenRes = await app.inject({
        method: "POST",
        url: "/api/v1/auth/reset-password",
        payload: { token: "b".repeat(64), newPassword: "NovaSenhaForte123" },
      });
      expect(badTokenRes.statusCode).toBe(400);

      await app.close();
    });
  });

  describe("Auditoria Fase 3 (Claude-BugHunter) — PQ-AUD-01 a PQ-AUD-09", () => {
    it("PQ-AUD-01: bloqueia prefixos internos webhook:/notify: no enqueueJobSchema e isola processQueueJob", async () => {
      expect(
        enqueueJobSchema.safeParse({
          queueId: "11111111-1111-4111-8111-111111111111",
          name: "webhook:payment.confirmed",
          payload: { endpointId: "22222222-2222-4222-8222-222222222222" },
        }).success
      ).toBe(false);

      expect(
        enqueueJobSchema.safeParse({
          queueId: "11111111-1111-4111-8111-111111111111",
          name: "NOTIFY:http",
          payload: { recipient: "https://example.com" },
        }).success
      ).toBe(false);

      const deliverSpy = vi.fn();
      const mockDb = {
        job: {
          findUnique: vi.fn().mockResolvedValue(null),
          update: vi.fn(),
        },
        webhookDelivery: {
          findFirst: vi.fn().mockResolvedValue(null),
          update: vi.fn(),
        },
        notificationEvent: {
          findFirst: vi.fn().mockResolvedValue(null),
          updateMany: vi.fn(),
        },
      };

      const deps: ProcessorDeps = {
        db: mockDb as unknown as ProcessorDeps["db"],
        jwtSecret: "secret-32-chars-minimum-for-worker-test",
        deliverWebhookFn: deliverSpy,
        emailAdapter: new SmtpEmailAdapter({ from: "noreply@pulsequeue.local" }),
        httpAdapter: new HttpNotificationAdapter(),
      };

      // Mesmo recebendo nome "webhook:..." em fila padrão, nunca dispara handleWebhookJob
      const standardResult = await processQueueJob(
        {
          id: "bull-forge-1",
          name: "webhook:payment.confirmed",
          attemptsMade: 0,
          data: {
            projectId: "proj-atacante",
            payload: { endpointId: "endpoint-vitima", deliveryId: "del-vitima" },
          },
        },
        deps,
        "standard"
      );
      expect(standardResult.status).toBe("ok");
      expect(deliverSpy).not.toHaveBeenCalled();
      expect(mockDb.webhookDelivery.findFirst).not.toHaveBeenCalled();

      // Mesmo no modo webhook, se delivery/endpoint não pertencer ao projectId, aborta
      const crossTenantWebhook = await processQueueJob(
        {
          id: "bull-wh-cross",
          name: "webhook:payment.confirmed",
          attemptsMade: 0,
          data: {
            projectId: "proj-atacante",
            payload: { endpointId: "endpoint-vitima", deliveryId: "del-vitima" },
          },
        },
        deps,
        "webhook"
      );
      expect(crossTenantWebhook).toEqual({ skipped: true, reason: "delivery_not_found_in_project" });
      expect(deliverSpy).not.toHaveBeenCalled();

      // No modo notification, se notificationId não pertencer ao projectId, aborta
      const crossTenantNotif = await processQueueJob(
        {
          id: "bull-notif-cross",
          name: "notify:http",
          attemptsMade: 0,
          data: {
            projectId: "proj-atacante",
            payload: { notificationId: "notif-vitima" },
          },
        },
        deps,
        "notification"
      );
      expect(crossTenantNotif).toEqual({ skipped: true, reason: "notification_not_found_in_project" });
      expect(mockDb.notificationEvent.updateMany).not.toHaveBeenCalled();
    });

    it("PQ-AUD-02: bloqueia faixas IPv6 NAT64/6to4/Teredo/Site-local, portas 8080/8443 e SSRF no schema de notificações", () => {
      const blockedIpv6 = [
        "64:ff9b::169.254.169.254",
        "64:ff9b:1::127.0.0.1",
        "::ffff:0:127.0.0.1",
        "2002:7f00:0001::1",
        "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
        "fec0::1",
        "100::1",
        "::127.0.0.1",
        "0:0:0:0:0:0:0:1",
        "::ffff:7f00:1",
      ];
      for (const ip of blockedIpv6) {
        expect(isPrivateOrReservedIp(ip)).toBe(true);
      }
      expect(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);

      expect(() => assertSyntacticallySafeWebhookUrl("http://example.com:8080/hook")).toThrow();
      expect(() => assertSyntacticallySafeWebhookUrl("https://example.com:8443/hook")).toThrow();
      expect(() => assertSyntacticallySafeWebhookUrl("https://example.com/hook")).not.toThrow();

      expect(
        createNotificationSchema.safeParse({
          channel: "HTTP",
          recipient: "http://169.254.169.254/latest/meta-data/",
          payload: { ok: true },
        }).success
      ).toBe(false);

      expect(
        createNotificationSchema.safeParse({
          channel: "EMAIL",
          recipient: "nao-e-um-email",
          payload: { ok: true },
        }).success
      ).toBe(false);
    });

    it("PQ-AUD-03: isola namespaces de filas de usuário e internas usando UUID completo no QueueManager", () => {
      const qm = new QueueManager(loadServerEnv({ NODE_ENV: "test" }));
      const projA = "aaaaaaaa-1111-4111-8111-111111111111";
      const projB = "aaaaaaaa-2222-4222-8222-222222222222";

      const userKeyA = qm.buildQueueKey(projA, "email-notifications");
      const userKeyB = qm.buildQueueKey(projB, "email-notifications");
      const sysKeyA = qm.buildInternalQueueKey(projA, "email-notifications");

      expect(userKeyA).not.toBe(userKeyB);
      expect(userKeyA).not.toBe(sysKeyA);
      expect(userKeyA).toContain(projA);
      expect(sysKeyA.startsWith("pq_sys_")).toBe(true);
    });

    it("PQ-AUD-04 & PQ-AUD-09: oculta Swagger e remove unsafe-inline em produção e valida tipos em verify-signature", async () => {
      const prodApp = await buildApiServer(
        loadServerEnv({
          NODE_ENV: "production",
          JWT_SECRET: "a".repeat(48),
          TRUST_PROXY: "1",
          WEBHOOK_ENCRYPTION_KEY: "",
          REDIS_PORT: "6399",
        })
      );

      const docsRes = await prodApp.inject({ method: "GET", url: "/docs/json" });
      expect(docsRes.statusCode).toBe(404);

      const infoRes = await prodApp.inject({ method: "GET", url: "/api/v1/info" });
      expect(infoRes.statusCode).toBe(200);
      expect(String(infoRes.headers["content-security-policy"] ?? "")).not.toContain("'unsafe-inline'");

      const badVerify = await prodApp.inject({
        method: "POST",
        url: "/api/v1/webhooks/verify-signature",
        payload: { payload: "ok", secret: { obj: true }, signatureHeader: 12345 },
      });
      expect(badVerify.statusCode).toBe(400);

      await prodApp.close();
    });

    it("PQ-AUD-07: inclui tokenVersion no JWT, deriva chave HKDF separada e possui hash dummy válido", () => {
      const secret = "jwt-secret-with-more-than-32-characters-2026";
      const token = signSessionToken(
        { sub: "u-1", email: "u@exemplo.com", name: "User", ver: 3 },
        secret,
        1
      );
      const decoded = verifySessionToken(token, secret);
      expect(decoded?.ver).toBe(3);

      const derived = resolveWebhookEncryptionKey({ JWT_SECRET: secret, WEBHOOK_ENCRYPTION_KEY: undefined });
      expect(derived).not.toBe(secret);
      expect(derived.length).toBe(64);

      const dedicated = "z".repeat(40);
      expect(resolveWebhookEncryptionKey({ JWT_SECRET: secret, WEBHOOK_ENCRYPTION_KEY: dedicated })).toBe(
        dedicated
      );

      expect(verifyPassword("qualquer-senha-errada", DUMMY_PASSWORD_HASH)).toBe(false);
    });

    it("PQ-AUD-08: worker respeita status CANCELLED e não executa job cancelado", async () => {
      const mockDb = {
        job: {
          findUnique: vi.fn().mockResolvedValue({
            id: "job-cancelled-1",
            queueId: "q-1",
            name: "send-email",
            payload: {},
            status: "CANCELLED",
            maxAttempts: 3,
            queue: { id: "q-1", projectId: "proj-1", deletedAt: null },
          }),
          update: vi.fn(),
        },
      };

      const deps: ProcessorDeps = {
        db: mockDb as unknown as ProcessorDeps["db"],
        jwtSecret: "secret-32-chars-minimum-for-worker-test",
        deliverWebhookFn: deliverWebhook,
        emailAdapter: new SmtpEmailAdapter({ from: "noreply@pulsequeue.local" }),
        httpAdapter: new HttpNotificationAdapter(),
      };

      const res = await processQueueJob(
        {
          id: "bull-cancel-1",
          name: "send-email",
          attemptsMade: 0,
          data: { jobDbId: "job-cancelled-1", projectId: "proj-1", payload: {} },
        },
        deps,
        "standard"
      );

      expect(res).toEqual({ skipped: true, reason: "job_cancelled" });
      expect(mockDb.job.update).not.toHaveBeenCalled();
    });
  });
});
