import { describe, expect, it } from "vitest";
import { buildApiServer } from "../src/server.js";
import { loadServerEnv } from "@pulsequeue/config";

describe("API Fastify — rotas iniciais da Fase 1", () => {
  it("responde /api/v1/info com cabeçalho x-correlation-id", async () => {
    const app = await buildApiServer(loadServerEnv({ NODE_ENV: "test" }));
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/info",
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["x-correlation-id"]).toBeTruthy();
    expect(res.json()).toEqual({
      name: "PulseQueue",
      version: "1.0.0",
      environment: "test",
    });

    await app.close();
  });

  it("responde /health com diagnóstico das dependências sem falhar quando offline", async () => {
    const app = await buildApiServer(loadServerEnv({ NODE_ENV: "test", REDIS_PORT: "6399" }));
    const res = await app.inject({
      method: "GET",
      url: "/health",
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.service).toBe("pulsequeue-api");
    expect(["ok", "degraded"]).toContain(body.status);
    expect(body.dependencies).toHaveProperty("postgres");
    expect(body.dependencies).toHaveProperty("redis");

    await app.close();
  });
});
