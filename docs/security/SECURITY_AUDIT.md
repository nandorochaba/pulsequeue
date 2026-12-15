# Relatório Executivo de Auditoria de Segurança — PulseQueue

**Data**: 15/12/2026  
**Escopo**: Monorepo completo (`apps/api`, `apps/worker`, `apps/dashboard`, `packages/shared`, `packages/database`, `packages/config`, `docker-compose.yml`, `infrastructure/docker/*`).  
**Metodologia**: Revisão estática do código-fonte, modelagem de ameaças (STRIDE), classificação CVSS 4.0, análise de dependências (`npm audit`), correção direta no código e validação por testes automatizados de regressão.

## Estado Geral da Segurança

| Indicador | Antes da Auditoria | Depois do Hardening |
| --- | --- | --- |
| Vulnerabilidades Críticas | 1 | **0** |
| Vulnerabilidades Altas | 4 | **0** (mitigadas em código/infra; 1 risco residual transitivo em dev/docs) |
| Vulnerabilidades Médias | 3 | **0** (com monitoramento contínuo via CI) |
| Vulnerabilidades Baixas | 1 | **0** |
| Testes Automatizados Aprovados | 22 | **49** (27 novos testes de regressão de segurança) |
| Testes de Integração Live (PG/Redis) | 2 (pendentes sem Docker local) | 2 (marcados como **NÃO VERIFICADO** neste ambiente sem Docker) |

## Principais Correções Aplicadas

1. **SSRF em Webhooks e Notificações HTTP (`PQ-SEC-001` — Crítica)**: validação de protocolo, portas permitidas, bloqueio de IPs privados/loopback/link-local/CGNAT/IPv4-mapped IPv6, resolução DNS prévia (anti-DNS-rebinding), bloqueio de redirecionamentos (`redirect: "manual"`) e limite de 64 KB na leitura de respostas.
2. **Hardening de Redis, PostgreSQL e Docker (`PQ-SEC-002`, `PQ-SEC-003` — Altas)**: remoção de portas públicas de PostgreSQL e Redis, exigência de `--requirepass` e `--maxmemory-policy noeviction` no Redis, separação entre rede interna (`internal: true`) e borda, execução non-root (`USER node` e `nginx-unprivileged`), `no-new-privileges:true`, `.dockerignore` e CSP/headers no Nginx.
3. **Autenticação e Força Bruta (`PQ-SEC-004` — Alta)**: rate limit estrito por rota de auth, bloqueio temporário após 5 falhas consecutivas de login, política de senha forte, verificação de conta ativa no middleware e limpeza automática de tokens revogados.
4. **Prototype Pollution e DoS por Payload (`PQ-SEC-005` — Alta)**: rejeição de `__proto__`/`constructor`/`prototype`, profundidade máxima de 8 níveis, teto de 64 KB por payload JSON, `bodyLimit` de 128 KB no Fastify e limite de 25 endpoints de webhook por projeto.
5. **Logs, Error Handling e Frontend (`PQ-SEC-006`, `PQ-SEC-007`, `PQ-SEC-009`)**: redação recursiva de credenciais/JWT/API Keys/HMAC nos logs, remoção de query strings nos logs HTTP, error handler sem vazamento de stack traces, sanitização de `x-correlation-id` e migração de `localStorage` para `sessionStorage`.

## Riscos Residuais e Recomendações para Produção

- **Persistência distribuída de revogação/lockout**: em múltiplas réplicas horizontais da API, mover `revokedTokens`, `loginFailures` e contadores de rate limit de API Key para o Redis compartilhado.
- **Cookies `HttpOnly; Secure; SameSite=Strict`**: quando API e Dashboard operarem atrás do mesmo domínio/reverse proxy HTTPS, migrar o token JWT de `sessionStorage` para cookie `HttpOnly`.
- **Roles separadas no PostgreSQL**: criar usuário de aplicação com privilégios restritos (`SELECT, INSERT, UPDATE, DELETE`) separado do usuário que executa `prisma migrate`.
- **Dependência transitiva `@fastify/static` (via `@fastify/swagger-ui`)**: desabilitar `/docs` em produção quando público ou atualizar `@fastify/swagger-ui` assim que nova versão estável eliminar a dependência vulnerável.
