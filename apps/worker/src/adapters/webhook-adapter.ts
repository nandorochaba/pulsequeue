import {
  assertSafeOutboundUrl,
  readBoundedResponseText,
  safePinnedHttpRequest,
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
  fetchImpl?: FetchLike,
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

  const boundedTimeoutMs = Math.min(Math.max(500, req.timeoutMs), 15_000);
  const requestHeaders = {
    "Content-Type": "application/json",
    "User-Agent": "PulseQueue-Webhook/1.0",
    ...headersSent,
  };

  // Caminho padrão de produção: transporte HTTP/HTTPS nativo com IP pinning no socket
  // (elimina janela TOCTOU de DNS Rebinding e bloqueia redirecionamentos).
  if (!fetchImpl) {
    try {
      const pinnedRes = await safePinnedHttpRequest({
        url: req.url,
        method: "POST",
        headers: requestHeaders,
        body: bodyString,
        timeoutMs: boundedTimeoutMs,
        maxResponseBytes: 65_536,
        dnsLookupFn,
      });

      const durationMs = Date.now() - startedAt;
      if (pinnedRes.status >= 300 && pinnedRes.status < 400) {
        return {
          ok: false,
          httpStatus: pinnedRes.status,
          responseBody: null,
          durationMs,
          errorMessage: `Redirecionamento HTTP ${pinnedRes.status} bloqueado por política anti-SSRF.`,
          headersSent,
        };
      }

      const ok = pinnedRes.status >= 200 && pinnedRes.status < 300;
      return {
        ok,
        httpStatus: pinnedRes.status,
        responseBody: pinnedRes.bodyText.slice(0, 512),
        durationMs,
        errorMessage: ok ? null : `HTTP ${pinnedRes.status}`,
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
    }
  }

  // Caminho com fetchImpl injetado (testes unitários): valida SSRF antes de invocar o mock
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

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), boundedTimeoutMs);

  try {
    const response = await fetchImpl(req.url, {
      method: "POST",
      headers: requestHeaders,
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
      responseBody: rawText.slice(0, 512),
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
