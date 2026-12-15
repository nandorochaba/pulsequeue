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
| `PQ-SEC-008` | Vulnerabilidade transitiva em `@fastify/static` (via `@fastify/swagger-ui`) e ausência de CI de segurança | `package.json`, `.github/workflows/security.yml` | **MÉDIA** | 5.9 | **MITIGADA / MONITORADA** |
| `PQ-SEC-009` | Token JWT em `localStorage` e cabeçalho `x-correlation-id` sem sanitização contra log injection | `apps/dashboard/src/lib/api.ts`, `apps/api/src/server.ts` | **BAIXA** | 4.3 | **CORRIGIDA** |

## Evidências Técnicas Principais

- **PQ-SEC-001**: `createWebhookEndpointSchema` validava apenas prefixo `http://`/`https://`, permitindo endereços como `http://169.254.169.254/latest/meta-data/` ou `http://redis:6379`. Corrigido com `packages/shared/src/ssrf.ts` (`assertSafeOutboundUrl`, validação DNS, bloqueio de redirecionamentos `redirect: "manual"` e leitura limitada a 64 KB).
- **PQ-SEC-002**: `docker-compose.yml` expunha `5432:5432` e `6379:6379` sem autenticação no Redis e sem propagar `JWT_SECRET`/`REDIS_PASSWORD` ao worker. Corrigido com rede `pulsequeue_internal` (`internal: true`), `--requirepass` e `noeviction`.
- **PQ-SEC-008**: `npm audit` reportou alertas em `@fastify/static <= 10.1.1` (transitivo de `@fastify/swagger-ui`). Pipeline `.github/workflows/security.yml` foi criado para auditoria contínua e detecção de segredos com Gitleaks; recomenda-se desativar `/docs` em ambientes públicos de produção.
