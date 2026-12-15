# Modelo de Ameaças (STRIDE) — PulseQueue

## 1. Inventário de Ativos Críticos

- **Credenciais de usuários**: hashes `scrypt` (`users.password_hash`), sessões JWT HS256.
- **API Keys de projetos**: hashes SHA-256 (`api_keys.key_hash`), escopos e limites por projeto.
- **Segredos HMAC de Webhooks**: criptografados em repouso com AES-256-GCM (`webhook_endpoints.secret_enc`).
- **Dados operacionais multi-tenant**: filas, payloads de jobs, histórico de tentativas, DLQ e logs de auditoria.
- **Infraestrutura interna**: PostgreSQL, Redis/BullMQ e rede interna dos containers.

## 2. Superfícies de Ataque

1. **API REST pública (`/api/v1/*`)**: autenticação, validação de entrada, isolamento multi-tenant, upload de payloads JSON e SSE.
2. **Motor de saída HTTP (`apps/worker`)**: entrega de webhooks e notificações HTTP para URLs fornecidas por clientes (alto risco de SSRF e exaustão de memória).
3. **Frontend SPA (`apps/dashboard`)**: armazenamento de sessão, renderização de dados de jobs/logs (XSS) e headers HTTP no Nginx.
4. **Infraestrutura Docker**: portas expostas, execução como root, acesso direto ao Redis/PostgreSQL e segredos em variáveis de ambiente.

## 3. Análise STRIDE

| Categoria | Ameaça Identificada | Mitigação Implementada |
| --- | --- | --- |
| **Spoofing** | Força bruta em `/auth/login`, reutilização de JWT após logout ou uso de API Key revogada | Lockout após 5 falhas/15min, rate limit por rota, revogação de JWT, validação de `isActive`/`revokedAt` |
| **Tampering** | Adulteração de payloads de webhook, replay attacks, prototype pollution em JSON | Assinatura HMAC-SHA256 + janela anti-replay 300s + `timingSafeEqual` + bloqueio de `__proto__`/`constructor`/`prototype` |
| **Repudiation** | Ações administrativas sem rastreabilidade | `AuditLog` append-only com `actorId`, `organizationId`, `projectId`, `action` e `correlationId` sanitizado |
| **Information Disclosure** | SSRF para metadata de nuvem/serviços internos, vazamento de segredos em logs ou stack traces | `assertSafeOutboundUrl` com DNS lookup + bloqueio de redirect, `redactSensitiveValue`, error handler sanitizado |
| **Denial of Service** | Payloads gigantes, JSON profundo, respostas HTTP infinitas em webhooks, abuso de criação de endpoints | `bodyLimit` 128 KB, limite 64 KB por payload, profundidade máx. 8, leitura limitada a 64 KB, cota de 25 webhooks/projeto |
| **Elevation of Privilege** | Acesso cross-tenant (IDOR/BOLA) entre projetos/organizações ou container root | `assertProjectAccess` validando vínculo org/projeto/escopo no banco + containers non-root + rede interna isolada |
