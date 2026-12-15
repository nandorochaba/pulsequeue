import { signWebhookPayload } from "@pulsequeue/shared";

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

export async function deliverWebhook(
  req: WebhookDeliveryRequest,
  fetchImpl: FetchLike = fetch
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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(500, req.timeoutMs));

  try {
    const response = await fetchImpl(req.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "PulseQueue-Webhook/1.0",
        ...headersSent,
      },
      body: bodyString,
      signal: controller.signal,
    });

    const rawText = await response.text().catch(() => "");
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
        ? `Timeout após ${req.timeoutMs}ms`
        : err instanceof Error
          ? err.message
          : "Erro de rede ao entregar webhook",
      headersSent,
    };
  } finally {
    clearTimeout(timer);
  }
}
