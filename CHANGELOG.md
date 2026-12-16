# Changelog — PulseQueue

Todas as mudanças relevantes deste projeto são documentadas neste arquivo seguindo o padrão [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e [Versionamento Semântico (SemVer)](https://semver.org/lang/pt-BR/).

---

## [1.1.0] — 2026-12-16

### Contexto (Por quê foi feito)
Após auditoria white-box completa em toda a base (API, Worker, Dashboard, pacotes compartilhados, Prisma, Docker, Nginx, Render, Vercel e CI), foram identificadas **9 vulnerabilidades de segurança** (`PQ-AUD-01` a `PQ-AUD-09`), **9 avisos em dependências de produção** (`npm audit --omit=dev`) e **5 quebras de contrato** entre `apps/dashboard` e `apps/api`. Esta versão corrige integralmente todos os pontos e zera vulnerabilidades em produção.

### Segurança (O quê e Como foi feito)
- **`PQ-AUD-01` (Crítica — Isolamento Multi-Tenant no Worker):** separados handlers de filas internas (`webhook-deliveries`, `email-notifications`, `whatsapp-messages`, `notification-http`) das filas de usuário em `apps/worker/src/index.ts` e `processor.ts`; removido roteamento por prefixo de nome (`webhook:`/`notify:`) em filas de usuário e imposto filtro obrigatório por `projectId` e `deletedAt: null` nas queries/updates do Worker.
- **`PQ-AUD-02` (Alta — Anti-SSRF / DNS Rebinding):** criado `Agent` Undici com `lookup` anti-SSRF em `packages/shared/src/ssrf.ts` validando IPs no momento da conexão (fim do TOCTOU), bloqueio de prefixos privados IPv4/IPv6 e validação de URLs em webhooks e notificações.
- **`PQ-AUD-03` (Alta — Quotas e Namespaces de Filas):** namespaces separados `pq:user` / `pq:sys` com UUID completo no `buildQueueKey`, limpeza de workers órfãos e quotas por conta/projeto.
- **`PQ-AUD-04` (Alta — Proxy e Rate Limit):** `TRUST_PROXY` configurável e seguro para Fastify `5.12.10` (`GHSA-444r-cwp2-x5xf`: `"false"` local e `"loopback, linklocal, uniquelocal"` em produção), `@fastify/rate-limit` em Redis com `skipOnError: true` e reutilização do cliente Redis em `/health`.
- **`PQ-AUD-05` (Alta — Credenciais Padrão):** seed de conta `OWNER` tornado *opt-in* e removidas credenciais hardcoded do bundle de produção em `AuthView.tsx`, `render.yaml` e `packages/database/src/seed.ts`.
- **`PQ-AUD-06` (Alta — Ciclo de Vida de SSE):** limite de conexões simultâneas e revalidação periódica de sessão/revogação no stream SSE (`apps/api/src/routes/metrics.ts`).
- **`PQ-AUD-07` (Média — Auth, JWT e Criptografia):** migration Prisma `0002_security_hardening` adicionando `User.token_version` (invalidação de JWT após reset de senha), operações atômicas `GETDEL`/Lua no Redis, chave de criptografia de webhooks separada de `JWT_SECRET` e mitigação de timing oracle no login.
- **`PQ-AUD-08` (Média — Concorrência e Estado):** reivindicação atômica no reprocessamento de DLQ, transação para cota de webhooks e cancelamento real no BullMQ com `JobStatus.CANCELLED`.
- **`PQ-AUD-09` (Média — Infra, Headers e CI):** `/docs` (Swagger UI) desabilitado em produção, headers de segurança corrigidos em `infrastructure/docker/nginx.conf` e `apps/dashboard/vercel.json`, validação Zod em `/webhooks/verify-signature` e UUIDs em todas as rotas, filtro `deletedAt: null` em organizações, `REDISCLI_AUTH` no `docker-compose.yml`, Dockerfiles enxutos com `npm ci --omit=dev` e `npm audit --omit=dev --audit-level=high` bloqueante em `.github/workflows/security.yml`.

### Corrigido (Contratos Dashboard × API)
- Alinhada listagem de jobs (`{ items }`) e criação via `queueId` em `apps/dashboard/src/lib/api.ts` e `JobsPage.tsx`.
- Alinhados envio de `retryPolicy` e leitura de `stats` em `QueuesPage.tsx`.
- Corrigida exibição do `signingSecret` após criação/rotação em `WebhooksPage.tsx`.
- Ajustado fluxo de `forgot-password` sem vazamento de token em tabelas de projeto.

### Atualizado (Dependências)
- `fastify` `^5.12.10`, `@fastify/cors` `^11.4.3`, `@fastify/helmet` `^13.2.1`, `@fastify/rate-limit` `^11.3.0`, `@fastify/swagger` `^9.10.0`, `@fastify/swagger-ui` `^6.1.5`, `zod` `^4.6.7`, `bullmq` `^6.7.15`.
- Resultado de `npm audit --omit=dev --audit-level=high`: **0 vulnerabilidades**.

### Verificação
- `npm run build` (6/6 workspaces), `npm run typecheck` (6/6 workspaces) e `npm test` (58 passed, 36/36 em `tests/security/hardening.test.ts`).

---

## [1.0.0] — 2026-12-15

### Adicionado
- Versão inicial completa do **PulseQueue** (monorepo com `apps/api`, `apps/worker`, `apps/dashboard`, `packages/shared`, `packages/config`, `packages/database`).
- Filas distribuídas com BullMQ/Redis, DLQ, webhooks assinados via HMAC, notificações, SSE em tempo real, documentação arquitetural com 5 diagramas Mermaid e suporte a deploy na Render/Vercel.
