# Registro de Vulnerabilidades — PulseQueue

Classificação baseada na referência **CVSS 4.0**.

| ID | Vulnerabilidade | Componente | Gravidade | CVSS 4.0 | Status |
| --- | --- | --- | --- | --- | --- |
| `PQ-SEC-001` | SSRF em entregas de Webhooks e Notificações HTTP (sem bloqueio de IPs privados, DNS rebinding ou redirects) | `apps/api/src/routes/webhooks.ts`, `apps/worker/src/adapters/*` | **CRÍTICA** | 9.1 | **CORRIGIDA** |
| `PQ-SEC-002` | Redis sem senha (`--requirepass`) e portas 5432/6379 expostas em `0.0.0.0` no Docker Compose | `docker-compose.yml` | **ALTA** | 8.2 | **CORRIGIDA** |
| `PQ-SEC-003` | Containers executados como `root` e Dashboard Nginx sem CSP nem headers de segurança | `infrastructure/docker/*` | **ALTA** | 7.8 | **CORRIGIDA** |
| `PQ-SEC-004` | Ausência de proteção contra força bruta no login, política de senha fraca e falta de checagem de conta ativa | `apps/api/src/routes/auth.ts`, `apps/api/src/lib/auth.ts` | **ALTA** | 7.5 | **CORRIGIDA** |
| `PQ-SEC-005` | Ausência de bloqueio de Prototype Pollution, profundidade/tamanho de payload JSON e cota de endpoints | `packages/shared/src/schemas.ts`, `apps/api/src/server.ts` | **ALTA** | 7.3 | **CORRIGIDA** |
| `PQ-SEC-006` | Error handler ausente (risco de vazamento interno em 500) e Helmet CSP desabilitado na API | `apps/api/src/server.ts` | **MÉDIA** | 6.5 | **CORRIGIDA** |
| `PQ-SEC-007` | Redação incompleta de padrões de segredos em strings/arrays nos logs e logging de query strings | `packages/shared/src/logger.ts`, `apps/api/src/server.ts` | **MÉDIA** | 6.1 | **CORRIGIDA** |
| `PQ-SEC-008` | Vulnerabilidade transitiva em `@fastify/static` (via `@fastify/swagger-ui`), `fastify` 4.x e `zod` 3.x | `package.json`, `apps/api/package.json`, `.github/workflows/security.yml` | **ALTA** | 7.5 | **CORRIGIDA** |
| `PQ-SEC-009` | Token JWT em `localStorage` e cabeçalho `x-correlation-id` sem sanitização contra log injection | `apps/dashboard/src/lib/api.ts`, `apps/api/src/server.ts` | **BAIXA** | 4.3 | **CORRIGIDA** |

## Evidências Técnicas Principais

- **PQ-SEC-001**: `createWebhookEndpointSchema` validava apenas prefixo `http://`/`https://`, permitindo endereços como `http://169.254.169.254/latest/meta-data/` ou `http://redis:6379`. Corrigido com `packages/shared/src/ssrf.ts` (`assertSafeOutboundUrl`, validação DNS, bloqueio de redirecionamentos `redirect: "manual"` e leitura limitada a 64 KB).
- **PQ-SEC-002**: `docker-compose.yml` expunha `5432:5432` e `6379:6379` sem autenticação no Redis e sem propagar `JWT_SECRET`/`REDIS_PASSWORD` ao worker. Corrigido com rede `pulsequeue_internal` (`internal: true`), `--requirepass` e `noeviction`.
- **PQ-SEC-008**: Dependências de produção atualizadas para `fastify@5.12.10`, `@fastify/cors@11.4.3`, `@fastify/helmet@13.2.1`, `@fastify/rate-limit@11.3.0`, `@fastify/swagger@9.10.0`, `@fastify/swagger-ui@6.1.5`, `zod@4.6.7` e `bullmq@6.7.15`, zerando completamente os alertas de `npm audit --omit=dev` (0 vulnerabilidades) e ativando gate bloqueante `--audit-level=high` no CI; `/docs` também permanece desativado por padrão em `NODE_ENV=production` (`ENABLE_SWAGGER=false`).

---

## Auditoria Fase 3 — Hardening Avançado e Isolamento Multi-Tenant

| ID | Vulnerabilidade | Componente | Gravidade | CVSS 3.1 | Status |
| --- | --- | --- | --- | :---: | --- |
| `PQ-AUD-01` | Cross-Tenant Webhook Forgery e bypass de escopo via Job Name Confusion no Worker (`webhook:` / `notify:`) | `apps/worker/src/processor.ts`, `apps/worker/src/index.ts`, `packages/shared/src/schemas.ts` | **CRÍTICA** | 9.1 | **CORRIGIDA** |
| `PQ-AUD-02` | Bypass de SSRF via DNS Rebinding (TOCTOU) com Full-Read, prefixos IPv6 (NAT64/6to4/Teredo) e portas 8080/8443 | `packages/shared/src/ssrf.ts`, `apps/worker/src/adapters/*`, `apps/api/src/routes/notifications.ts` | **ALTA** | 8.1 | **CORRIGIDA** |
| `PQ-AUD-03` | Vazamento de Workers órfãos no Redis, falta de quotas e colisão de slugs/prefixo UUID de 32 bits | `apps/worker/src/index.ts`, `apps/api/src/lib/queue-manager.ts`, `apps/api/src/routes/organizations.ts`, `apps/api/src/routes/queues.ts` | **ALTA** | 7.5 | **CORRIGIDA** |
| `PQ-AUD-04` | Ausência de `trustProxy` no Fastify, rate-limit não distribuído e leak de conexões Redis em `/health` | `apps/api/src/server.ts`, `packages/config/src/env.ts`, `render.yaml` | **ALTA** | 7.5 | **CORRIGIDA** |
| `PQ-AUD-05` | Seed de demonstração com execução *opt-out* e credenciais demo hardcoded fora de modo portfólio | `scripts/start-render.mjs`, `packages/database/src/seed.ts`, `apps/dashboard/src/components/AuthView.tsx` | **ALTA** | 7.5 | **CORRIGIDA** |
| `PQ-AUD-06` | Stream SSE sem revalidação periódica de sessão/revogação e sem limite de conexões simultâneas | `apps/api/src/routes/metrics.ts`, `apps/api/src/lib/auth.ts` | **ALTA** | 7.4 | **CORRIGIDA** |
| `PQ-AUD-07` | JWT não invalidado após reset de senha, TOCTOU no reset token, lockout/rate-limit não atômicos no Redis, timing oracle no login e reuso de `JWT_SECRET` para AES-GCM | `apps/api/src/routes/auth.ts`, `apps/api/src/lib/auth.ts`, `packages/shared/src/crypto.ts`, `packages/database/prisma/schema.prisma` | **MÉDIA** | 6.8 | **CORRIGIDA** |
| `PQ-AUD-08` | Race conditions no reprocessamento da DLQ e quota de webhooks; cancelamento falso e retry ignorado no BullMQ | `apps/api/src/routes/dlq.ts`, `apps/api/src/routes/jobs.ts`, `apps/api/src/routes/webhooks.ts`, `apps/worker/src/processor.ts` | **MÉDIA** | 6.5 | **CORRIGIDA** |
| `PQ-AUD-09` | Swagger UI ativo em produção, herança quebrada de `add_header` no Nginx, CSP/HSTS ausentes na Vercel, validação Zod/UUID ausente e hardening Docker/CI | `apps/api/src/server.ts`, `infrastructure/docker/*`, `apps/dashboard/vercel.json`, `docker-compose.yml`, `.github/workflows/security.yml` | **MÉDIA** | 5.9 | **CORRIGIDA** |
