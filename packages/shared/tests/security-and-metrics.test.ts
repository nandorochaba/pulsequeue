import { describe, expect, it } from "vitest";
import {
  computeLatencyStats,
  decryptSecret,
  encryptSecret,
  generateApiKey,
  hashPassword,
  sha256Hex,
  signSessionToken,
  signWebhookPayload,
  verifyPassword,
  verifySessionToken,
  verifyWebhookSignature,
} from "../src/index.js";

describe("Segurança criptográfica e métricas do PulseQueue", () => {
  it("gera hash scrypt único e verifica senhas corretamente", () => {
    const hash1 = hashPassword("PulseQueue@2026");
    const hash2 = hashPassword("PulseQueue@2026");

    expect(hash1).not.toBe(hash2);
    expect(verifyPassword("PulseQueue@2026", hash1)).toBe(true);
    expect(verifyPassword("SenhaErrada@2026", hash1)).toBe(false);
    expect(verifyPassword("PulseQueue@2026", "formato-invalido")).toBe(false);
  });

  it("assina, valida e rejeita tokens JWT adulterados ou expirados", () => {
    const secret = "test-jwt-secret-with-at-least-32-characters";
    const token = signSessionToken(
      { sub: "user-123", email: "dev@exemplo.com.br", name: "Dev" },
      secret,
      3600
    );
    const payload = verifySessionToken(token, secret);

    expect(payload?.sub).toBe("user-123");
    expect(payload?.email).toBe("dev@exemplo.com.br");
    expect(verifySessionToken(`${token}tampered`, secret)).toBeNull();
    expect(verifySessionToken(token, "outro-segredo-completamente-diferente")).toBeNull();

    const expired = signSessionToken(
      { sub: "user-123", email: "dev@exemplo.com.br", name: "Dev" },
      secret,
      -10
    );
    expect(verifySessionToken(expired, secret)).toBeNull();
  });

  it("gera API keys com prefixo identificável e hash SHA-256 determinístico", () => {
    const key = generateApiKey("live");

    expect(key.keyPrefix.startsWith("pq_live_")).toBe(true);
    expect(key.rawKey.startsWith(key.keyPrefix)).toBe(true);
    expect(key.keyHash).toBe(sha256Hex(key.rawKey));
  });

  it("criptografa e descriptografa segredos de webhook com AES-256-GCM", () => {
    const masterKey = "master-encryption-key-with-32-chars-minimum";
    const rawSecret = "whsec_segredo_super_protegido";
    const encrypted = encryptSecret(rawSecret, masterKey);

    expect(encrypted).not.toContain(rawSecret);
    expect(decryptSecret(encrypted, masterKey)).toBe(rawSecret);
    expect(() => decryptSecret(`${encrypted}00`, masterKey)).toThrow();
  });

  it("assina e valida HMAC-SHA256 com proteção contra replay e adulteração", () => {
    const secret = "whsec_test_hmac_2026";
    const body = JSON.stringify({ event: "payment.confirmed", orderId: "ord_123" });
    const nowSec = Math.floor(Date.now() / 1000);
    const signed = signWebhookPayload(body, secret, nowSec);

    expect(
      verifyWebhookSignature({
        payload: body,
        secret,
        signatureHeader: signed.headerValue,
        nowSec,
      }).valid
    ).toBe(true);

    // Payload alterado
    expect(
      verifyWebhookSignature({
        payload: `${body} `,
        secret,
        signatureHeader: signed.headerValue,
        nowSec,
      }).valid
    ).toBe(false);

    // Ataque de replay fora da janela de 300s
    expect(
      verifyWebhookSignature({
        payload: body,
        secret,
        signatureHeader: signed.headerValue,
        nowSec: nowSec + 600,
        toleranceSec: 300,
      }).valid
    ).toBe(false);
  });

  it("calcula estatísticas e percentis de latência corretamente", () => {
    const stats = computeLatencyStats([100, 150, 200, 250, 300, 400, 500, 800, 1000, 2000]);

    expect(stats.avgMs).toBe(570);
    expect(stats.p50Ms).toBeGreaterThanOrEqual(250);
    expect(stats.p95Ms).toBeGreaterThanOrEqual(1000);
    expect(stats.p99Ms).toBe(2000);
    expect(computeLatencyStats([])).toEqual({ avgMs: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 });
  });
});
