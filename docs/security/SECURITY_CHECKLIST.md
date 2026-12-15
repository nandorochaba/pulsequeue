# Checklist de Aprovação de Segurança — PulseQueue

| Critério | Status | Evidência |
| --- | --- | --- |
| Autenticação revisada | **APROVADO** | `apps/api/src/routes/auth.ts`, `apps/api/src/lib/auth.ts` |
| Sessões protegidas (expiração, revogação, `sessionStorage`) | **APROVADO** | `apps/api/src/lib/auth.ts`, `apps/dashboard/src/lib/api.ts` |
| Senhas armazenadas com hash seguro (`scrypt` + salt) | **APROVADO** | `packages/shared/src/crypto.ts`, testes unitários |
| API Keys protegidas (hash SHA-256, exibição única, escopos, rate limit) | **APROVADO** | `apps/api/src/routes/api-keys.ts`, `apps/api/src/lib/auth.ts` |
| Isolamento entre organizações validado em código | **APROVADO** | `assertProjectAccess` em todas as rotas de projeto |
| Proteção contra IDOR/BOLA | **APROVADO** | Derivação estrita de escopo via `request.auth` + validação UUID e vínculo no DB |
| Idempotência sob concorrência no PostgreSQL | **NÃO VERIFICADO (LIVE)** | Implementada via `UNIQUE (project_id, scope, key)` + teste em `tests/integration/postgres-redis.test.ts` (requer Postgres ativo) |
| Workers protegidos (validação, limites, DLQ) | **APROVADO** | `apps/worker/src/processor.ts`, `apps/worker/tests/processor.test.ts` |
| Retry exponencial e DLQ revisados | **APROVADO** | `packages/shared/src/backoff.ts`, testes do worker |
| HMAC-SHA256 e proteção contra replay validados | **APROVADO** | `packages/shared/src/crypto.ts`, testes unitários e API |
| SSRF mitigado (protocolo, IPv4/IPv6, DNS, redirect, resposta limitada) | **APROVADO** | `packages/shared/src/ssrf.ts`, 19 testes em `tests/security/hardening.test.ts` |
| PostgreSQL protegido (Prisma parametrizado, sem porta pública) | **APROVADO** | `docker-compose.yml`, schema Prisma (roles separadas recomendadas para prod) |
| Redis protegido (`--requirepass`, sem porta pública, `noeviction`) | **APROVADO** | `docker-compose.yml` |
| Docker revisado (non-root, rede interna, `.dockerignore`, Nginx CSP) | **APROVADO** | `docker-compose.yml`, `infrastructure/docker/*`, `.dockerignore` |
| Rate limiting validado | **APROVADO** | Global + rotas de auth + por API Key |
| Logs sem exposição de segredos | **APROVADO** | `packages/shared/src/logger.ts`, testes de regressão |
| Dependências analisadas (`npm audit`) e CI criado | **APROVADO** | `.github/workflows/security.yml`, vulnerabilidade transitiva documentada |
| Vulnerabilidades críticas e altas corrigidas | **APROVADO** | `docs/security/VULNERABILITIES.md` |
| Testes de regressão aprovados | **APROVADO** | 49/49 testes passando no Vitest |
| Documentação atualizada | **APROVADO** | `docs/security/*` e `SECURITY.md` |
