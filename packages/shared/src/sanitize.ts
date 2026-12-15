import { randomUUID } from "node:crypto";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_PAYLOAD_BYTES = 65_536; // 64 KB
const MAX_NESTING_DEPTH = 8;

export function hasForbiddenKeysOrExcessiveDepth(
  value: unknown,
  depth = 0
): { ok: true } | { ok: false; reason: string } {
  if (depth > MAX_NESTING_DEPTH) {
    return { ok: false, reason: `Profundidade máxima de JSON (${MAX_NESTING_DEPTH}) excedida.` };
  }

  if (Array.isArray(value)) {
    if (value.length > 500) {
      return { ok: false, reason: "Array excede o limite de 500 elementos." };
    }
    for (const item of value) {
      const check = hasForbiddenKeysOrExcessiveDepth(item, depth + 1);
      if (!check.ok) return check;
    }
    return { ok: true };
  }

  if (value && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    if (keys.length > 200) {
      return { ok: false, reason: "Objeto excede o limite de 200 propriedades." };
    }
    for (const key of keys) {
      if (FORBIDDEN_KEYS.has(key)) {
        return {
          ok: false,
          reason: `Propriedade proibida detectada no payload: ${key}.`,
        };
      }
      const check = hasForbiddenKeysOrExcessiveDepth(
        (value as Record<string, unknown>)[key],
        depth + 1
      );
      if (!check.ok) return check;
    }
  }

  return { ok: true };
}

export function validateSafeJsonPayload(
  payload: Record<string, unknown>,
  maxBytes = MAX_PAYLOAD_BYTES
): { ok: true } | { ok: false; reason: string } {
  const depthCheck = hasForbiddenKeysOrExcessiveDepth(payload, 0);
  if (!depthCheck.ok) return depthCheck;

  let serialized: string;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return { ok: false, reason: "Payload JSON não serializável." };
  }

  if (Buffer.byteLength(serialized, "utf8") > maxBytes) {
    return {
      ok: false,
      reason: `Payload excede o limite máximo permitido de ${maxBytes} bytes.`,
    };
  }

  return { ok: true };
}

const CORRELATION_ID_REGEX = /^[a-zA-Z0-9._-]{4,64}$/;

export function sanitizeCorrelationId(incoming: unknown): string {
  if (typeof incoming === "string") {
    const trimmed = incoming.trim();
    if (CORRELATION_ID_REGEX.test(trimmed)) {
      return trimmed;
    }
  }
  return randomUUID();
}
