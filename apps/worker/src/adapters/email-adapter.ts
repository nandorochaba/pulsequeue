import { assertSafeOutboundUrl, createLogger, safePinnedHttpRequest } from "@pulsequeue/shared";
import type { DnsLookupLike, FetchLike } from "./webhook-adapter.js";

const logger = createLogger("worker");

export interface NotificationDispatchInput {
  notificationId: string;
  channel: "EMAIL" | "WEBHOOK" | "HTTP" | "WHATSAPP";
  recipient: string;
  subject?: string | null;
  payload: Record<string, unknown>;
  correlationId: string;
}

export interface NotificationDispatchResult {
  delivered: boolean;
  provider: string;
  detail: string;
  durationMs: number;
}

export interface SmtpConfig {
  host?: string;
  port?: number;
  user?: string;
  pass?: string;
  from: string;
}

export class SmtpEmailAdapter {
  constructor(private readonly config: SmtpConfig) {}

  async send(input: NotificationDispatchInput): Promise<NotificationDispatchResult> {
    const startedAt = Date.now();

    if (!input.recipient.includes("@")) {
      throw new Error("Destinatário de e-mail inválido.");
    }

    const mode = this.config.host ? `smtp://${this.config.host}:${this.config.port ?? 587}` : "smtp-sandbox";
    logger.info("Notificação por e-mail processada", {
      correlationId: input.correlationId,
      meta: {
        notificationId: input.notificationId,
        from: this.config.from,
        to: input.recipient,
        subject: input.subject ?? "(sem assunto)",
        transport: mode,
      },
    });

    return {
      delivered: true,
      provider: mode,
      detail: `E-mail encaminhado para ${input.recipient}`,
      durationMs: Date.now() - startedAt,
    };
  }
}

export class HttpNotificationAdapter {
  constructor(
    private readonly fetchImpl?: FetchLike,
    private readonly dnsLookupFn?: DnsLookupLike
  ) {}

  async send(input: NotificationDispatchInput): Promise<NotificationDispatchResult> {
    const startedAt = Date.now();
    const isHttpTarget =
      /^https?:\/\//i.test(input.recipient) ||
      input.channel === "HTTP" ||
      input.channel === "WEBHOOK";

    if (isHttpTarget) {
      const bodyString = JSON.stringify({
        notificationId: input.notificationId,
        channel: input.channel,
        subject: input.subject,
        payload: input.payload,
      });

      const headers = {
        "Content-Type": "application/json",
        "X-Correlation-Id": input.correlationId,
      };

      if (!this.fetchImpl) {
        const res = await safePinnedHttpRequest({
          url: input.recipient,
          method: "POST",
          headers,
          body: bodyString,
          timeoutMs: 8000,
          maxResponseBytes: 16_384,
          dnsLookupFn: this.dnsLookupFn,
        });
        if (res.status >= 300 && res.status < 400) {
          throw new Error(`Redirecionamento HTTP ${res.status} bloqueado por política anti-SSRF.`);
        }
        if (res.status < 200 || res.status >= 300) {
          throw new Error(`Falha HTTP ${res.status} ao enviar notificação.`);
        }
        return {
          delivered: true,
          provider: "http",
          detail: `HTTP ${res.status}`,
          durationMs: Date.now() - startedAt,
        };
      }

      await assertSafeOutboundUrl(input.recipient, { dnsLookupFn: this.dnsLookupFn });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await this.fetchImpl(input.recipient, {
          method: "POST",
          headers,
          body: bodyString,
          redirect: "manual",
          signal: controller.signal,
        });
        if (res.status >= 300 && res.status < 400) {
          throw new Error(`Redirecionamento HTTP ${res.status} bloqueado por política anti-SSRF.`);
        }
        if (!res.ok) {
          throw new Error(`Falha HTTP ${res.status} ao enviar notificação.`);
        }
        return {
          delivered: true,
          provider: "http",
          detail: `HTTP ${res.status}`,
          durationMs: Date.now() - startedAt,
        };
      } finally {
        clearTimeout(timer);
      }
    }

    logger.info("Notificação externa registrada", {
      correlationId: input.correlationId,
      meta: {
        notificationId: input.notificationId,
        channel: input.channel,
        recipient: input.recipient,
      },
    });

    return {
      delivered: true,
      provider: input.channel.toLowerCase(),
      detail: `Notificação processada no canal ${input.channel}`,
      durationMs: Date.now() - startedAt,
    };
  }
}
