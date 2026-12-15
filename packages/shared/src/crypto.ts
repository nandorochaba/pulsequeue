import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

const SCRYPT_KEYLEN = 64;
const DEFAULT_REPLAY_WINDOW_SEC = 300;

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = scryptSync(password, salt, SCRYPT_KEYLEN);
  const expected = Buffer.from(keyHex, "hex");
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function generateApiKey(environment: "live" | "test" = "live"): {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
} {
  const prefixToken = randomBytes(4).toString("hex");
  const secretToken = randomBytes(24).toString("hex");
  const keyPrefix = `pq_${environment}_${prefixToken}`;
  const rawKey = `${keyPrefix}_${secretToken}`;
  return {
    rawKey,
    keyPrefix,
    keyHash: sha256Hex(rawKey),
  };
}

export function generateWebhookSecret(): {
  rawSecret: string;
  secretHash: string;
} {
  const rawSecret = `whsec_${randomBytes(24).toString("hex")}`;
  return {
    rawSecret,
    secretHash: sha256Hex(rawSecret),
  };
}

export function encryptSecret(plaintext: string, masterKey: string): string {
  const key = createHash("sha256").update(masterKey, "utf8").digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSecret(ciphertext: string, masterKey: string): string {
  const parts = ciphertext.split(":");
  if (parts.length !== 3) {
    throw new Error("Formato de segredo criptografado inválido.");
  }
  const [ivHex, tagHex, dataHex] = parts;
  const key = createHash("sha256").update(masterKey, "utf8").digest();
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex!, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex!, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex!, "hex")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function signWebhookPayload(
  payload: string,
  secret: string,
  timestampSec: number = Math.floor(Date.now() / 1000)
): { timestamp: number; signature: string; headerValue: string } {
  const signedContent = `${timestampSec}.${payload}`;
  const signature = createHmac("sha256", secret).update(signedContent, "utf8").digest("hex");
  return {
    timestamp: timestampSec,
    signature,
    headerValue: `t=${timestampSec},v1=${signature}`,
  };
}

export function verifyWebhookSignature(params: {
  payload: string;
  secret: string;
  signatureHeader: string;
  nowSec?: number;
  toleranceSec?: number;
}): { valid: boolean; reason?: string } {
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  const toleranceSec = params.toleranceSec ?? DEFAULT_REPLAY_WINDOW_SEC;

  const segments = Object.fromEntries(
    params.signatureHeader
      .split(",")
      .map((part) => part.trim().split("="))
      .filter((pair): pair is [string, string] => pair.length === 2)
  );

  const rawTs = segments["t"];
  const providedSig = segments["v1"];
  if (!rawTs || !providedSig) {
    return { valid: false, reason: "Cabeçalho de assinatura malformado." };
  }

  const timestamp = Number(rawTs);
  if (!Number.isFinite(timestamp)) {
    return { valid: false, reason: "Timestamp de assinatura inválido." };
  }

  if (Math.abs(nowSec - timestamp) > toleranceSec) {
    return { valid: false, reason: "Timestamp fora da janela permitida (proteção contra replay)." };
  }

  const expected = signWebhookPayload(params.payload, params.secret, timestamp).signature;
  const a = Buffer.from(providedSig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { valid: false, reason: "Assinatura HMAC inválida." };
  }

  return { valid: true };
}

export interface SessionTokenPayload {
  sub: string;
  email: string;
  name: string;
  iat: number;
  exp: number;
}

function base64UrlEncode(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export function signSessionToken(
  payload: Omit<SessionTokenPayload, "iat" | "exp">,
  secret: string,
  ttlHours = 24
): string {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: SessionTokenPayload = {
    ...payload,
    iat: now,
    exp: now + ttlHours * 3600,
  };
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64UrlEncode(JSON.stringify(fullPayload));
  const signature = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return `${header}.${body}.${signature}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000)
): SessionTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  if (!header || !body || !sig) return null;

  const expectedSig = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const parsed = JSON.parse(base64UrlDecode(body)) as SessionTokenPayload;
    if (!parsed.sub || !parsed.exp || parsed.exp <= nowSec) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
