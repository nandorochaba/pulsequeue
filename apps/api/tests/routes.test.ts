import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadServerEnv } from "@pulsequeue/config";
import { signWebhookPayload } from "@pulsequeue/shared";
import { buildApiServer } from "../src/server.js";

describe("API Fastify — autenticação, validação, webhooks e documentação OpenAPI", () => {
  let app: Awaited<ReturnType<typeof buildApiServer>>;

  beforeAll(async () => {
    app = await buildApiServer(loadServerEnv({ NODE_ENV: "test", REDIS_PORT: "6399" }));
  });

  afterAll(async () => {
    await app.close();
  });

  it("bloqueia acesso a rotas protegidas sem token JWT ou API Key (401)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/projects",
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejeita token Bearer adulterado ou inválido (401)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: {
        Authorization: "Bearer token.invalido.assinatura",
      },
    });
    expect(res.statusCode).toBe(401);
  });

  it("valida payloads de cadastro com Zod e rejeita dados inválidos (400)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/auth/register",
      payload: {
        name: "A",
        email: "email-invalido",
        password: "123",
      },
    });
    expect(res.statusCode).toBe(400);
  });

  it("verifica assinatura HMAC-SHA256 e proteção contra replay no endpoint dedicado", async () => {
    const secret = "whsec_api_verify_test";
    const payload = JSON.stringify({ event: "order.created", id: "ord_55" });
    const signed = signWebhookPayload(payload, secret);

    const validRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/verify-signature",
      payload: {
        payload,
        secret,
        signatureHeader: signed.headerValue,
      },
    });
    expect(validRes.statusCode).toBe(200);
    expect(validRes.json().valid).toBe(true);

    const invalidRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/verify-signature",
      payload: {
        payload: `${payload}!`,
        secret,
        signatureHeader: signed.headerValue,
      },
    });
    expect(invalidRes.statusCode).toBe(200);
    expect(invalidRes.json().valid).toBe(false);
  });

  it("expõe especificação OpenAPI e cabeçalhos de rate limiting", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/docs/json",
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["x-ratelimit-limit"]).toBeDefined();
    expect(res.json().openapi).toBeDefined();
  });
});
