# Webhooks e Assinatura HMAC-SHA256

## Fluxo de entrega assíncrona

1. Um evento é publicado em `POST /api/v1/projects/:projectId/webhooks/events`.
2. A API registra o evento em `webhook_events`, localiza endpoints ativos inscritos no `eventType`, cria registros em `webhook_deliveries` e enfileira entregas no BullMQ (`webhook-deliveries`).
3. O worker descriptografa o segredo do endpoint (armazenado com AES-256-GCM), assina o payload com **HMAC-SHA256**, aplica timeout via `AbortController` e registra código HTTP, corpo de resposta e duração.

## Cabeçalhos enviados

- `X-PulseQueue-Timestamp`: timestamp Unix em segundos.
- `X-PulseQueue-Signature`: assinatura no formato `v1=<hex_hmac_sha256>`.
- `X-PulseQueue-Event`: tipo do evento disparado.
- `X-PulseQueue-Delivery-Id`: identificador único da entrega.
- `X-Correlation-Id`: identificador de correlação distribuída.

## Verificação no receptor

A mensagem assinada segue o formato `${timestamp}.${rawBody}`. O receptor deve:
1. Rejeitar timestamps fora da janela de tolerância (padrão: 300 segundos) para proteção contra replay.
2. Recalcular `HMAC-SHA256(secret, "${timestamp}.${rawBody}")`.
3. Comparar usando `crypto.timingSafeEqual`.

A API também expõe `POST /api/v1/webhooks/verify-signature` para validação auxiliar em testes, além de suportar rotação imediata de segredos em `POST /api/v1/projects/:projectId/webhooks/:endpointId/rotate-secret`.
