import {
  assertSafeOutboundUrl,
  readBoundedResponseText,
  signWebhookPayload,
} from "@pulsequeue/shared";

export interface WebhookDeliveryRequest {
  url: string;
  secret: string;
  eventType: string;
  deliveryId: string;
  correlationId: string;
  payload: unknown;
  timeoutMs: number;
}

export interface WebhookDeliveryResult {
  ok: boolean;
  httpStatus: number | null;
  responseBody: string | null;
  durationMs: number;
  errorMessage: string | null;
  headersSent: {
    "X-PulseQueue-Timestamp": string;
    "X-PulseQueue-Signature": string;
    "X-PulseQueue-Event": string;
    "X-PulseQueue-Delivery-Id": string;
    "X-Correlation-Id": string;
  };
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type DnsLookupLike = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export async function deliverWebhook(
  req: WebhookDeliveryRequest,
  fetchImpl: FetchLike = fetch,
  dnsLookupFn?: DnsLookupLike
): Promise<WebhookDeliveryResult> {
  const startedAt = Date.now();
  const bodyString = JSON.stringify({
    id: req.deliveryId,
    event: req.eventType,
    timestamp: new Date().toISOString(),
    data: req.payload,
  });

  const signed = signWebhookPayload(bodyString, req.secret);
  const headersSent = {
    "X-PulseQueue-Timestamp": String(signed.timestamp),
    "X-PulseQueue-Signature": signed.headerValue,
    "X-PulseQueue-Event": req.eventType,
    "X-PulseQueue-Delivery-Id": req.deliveryId,
    "X-Correlation-Id": req.correlationId,
  };

  // Proteção anti-SSRF antes de qualquer conexão externa (protocolo, IP privado/reservado e DNS)
  try {
    await assertSafeOutboundUrl(req.url, { dnsLookupFn });
  } catch (ssrfErr) {
    return {
      ok: false,
      httpStatus: null,
      responseBody: null,
      durationMs: Date.now() - startedAt,
      errorMessage:
        ssrfErr instanceof Error ? ssrfErr.message : "Destino bloqueado por política anti-SSRF.",
      headersSent,
    };
  }

  const boundedTimeoutMs = Math.min(Math.max(500, req.timeoutMs), 15_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), boundedTimeoutMs);

  try {
    const response = await fetchImpl(req.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "PulseQueue-Webhook/1.0",
        ...headersSent,
      },
      body: bodyString,
      redirect: "manual",
      signal: controller.signal,
    });

    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        httpStatus: response.status,
        responseBody: null,
        durationMs: Date.now() - startedAt,
        errorMessage: `Redirecionamento HTTP ${response.status} bloqueado por política anti-SSRF.`,
        headersSent,
      };
    }

    const rawText = await readBoundedResponseText(response, 65_536);
    const durationMs = Date.now() - startedAt;
    const ok = response.status >= 200 && response.status < 300;

    return {
      ok,
      httpStatus: response.status,
      responseBody: rawText.slice(0, 2000),
      durationMs,
      errorMessage: ok ? null : `HTTP ${response.status}`,
      headersSent,
    };
  } catch (err) {
    const durationMs = Date.now() - startedAt;
    const isTimeout = err instanceof Error && err.name === "AbortError";
    return {
      ok: false,
      httpStatus: null,
      responseBody: null,
      durationMs,
      errorMessage: isTimeout
        ? `Timeout após ${boundedTimeoutMs}ms`
        : err instanceof Error
          ? err.message
          : "Erro de rede ao entregar webhook",
      headersSent,
    };
  } finally {
    clearTimeout(timer);
  }
}
