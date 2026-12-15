# Evidências de Testes de Segurança — PulseQueue

## Execução Automatizada (`npm test`)

- **Framework**: Vitest `2.1.9`
- **Resultado**: **49 testes aprovados**, **0 reprovados**, **2 testes de integração pulados** (aguardando PostgreSQL e Redis ativos via `RUN_INTEGRATION_TESTS=true`).

## Cobertura da Suíte de Segurança (`tests/security/hardening.test.ts`)

| Grupo de Testes | Cenários Validados | Resultado |
| --- | --- | --- |
| `PQ-SEC-001` (SSRF) | 14 URLs internas/privadas/metadata/file/porta proibida, checagem CIDR IPv4/IPv6/IPv4-mapped, DNS rebinding, bloqueio de redirect 302 no `deliverWebhook`, SSRF no `HttpNotificationAdapter`, limite de bytes na leitura de resposta | **19/19 APROVADOS** |
| `PQ-SEC-004` (Auth) | Rejeição de senha fraca, lockout após 5 falhas consecutivas de login e limpeza após sucesso, revogação imediata de token JWT | **3/3 APROVADOS** |
| `PQ-SEC-005` (Payload) | Bloqueio de `__proto__`/`constructor`/`prototype`, payloads > 64 KB e profundidade > 8 | **2/2 APROVADOS** |
| `PQ-SEC-007` & `009` | Redação recursiva de senhas/JWT/API Keys/HMAC em logs e sanitização de `x-correlation-id` contra CRLF/log injection | **2/2 APROVADOS** |
| `PQ-SEC-006` (API) | Presença de headers `x-content-type-options` e `content-security-policy`, bloqueio HTTP `413` para corpos > 128 KB | **1/1 APROVADO** |

## Testes Complementares Aprovados

- `packages/shared/tests/security-and-metrics.test.ts` (6/6): `scrypt`, JWT adulterado/expirado, API Key SHA-256, AES-256-GCM, HMAC-SHA256 com anti-replay e percentis.
- `apps/worker/tests/processor.test.ts` (5/5): ciclo completo do worker, `WAITING_RETRY`, encaminhamento para DLQ, entrega de webhook assinada e validação SMTP.
- `apps/api/tests/routes.test.ts` (5/5): bloqueio `401` sem credenciais, rejeição de Bearer inválido, validação Zod `400`, verificação HMAC-SHA256 e headers de rate limit.
- `packages/shared/tests/foundation.test.ts` (4/4) e `apps/api/tests/health.test.ts` (2/2).

## Cenários Marcados como NÃO VERIFICADO (Sem Docker Local)

- `tests/integration/postgres-redis.test.ts` (2 testes): consumo real BullMQ/Redis e corrida concorrente `UNIQUE (project_id, scope, key)` no PostgreSQL — prontos para execução via `RUN_INTEGRATION_TESTS=true npm test` quando o ambiente Docker estiver ativo.
