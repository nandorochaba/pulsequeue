# Autenticação, Segurança e API REST

## Modelos de autenticação

1. **Sessão de usuário (JWT HS256)**: utilizado pelo Dashboard (`Authorization: Bearer <token>`), com senhas armazenadas via `scrypt` + salt aleatório e comparação segura (`timingSafeEqual`).
2. **API Keys por projeto (`X-API-Key`)**: voltado para integrações servidor-a-servidor.
   - Geradas com entropia criptográfica (`pq_live_<prefixo>_<segredo>`).
   - Exibidas **uma única vez** na criação.
   - Persistidas apenas como hash SHA-256 (`key_hash`) e prefixo identificável (`key_prefix`).
   - Possuem escopos granulares (`queues:read`, `jobs:write`, `webhooks:write`, `dlq:manage`) e limite de requisições por minuto (`rate_limit`).

## Isolamento multi-tenant

Todas as operações sensíveis validam no backend (`assertProjectAccess`) se:
- o usuário autenticado pertence à organização dona do projeto e possui papel suficiente (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`); ou
- a API Key pertence **exclusivamente** ao `projectId` requisitado, não está revogada e contém o escopo necessário.

## Proteções aplicadas

- `@fastify/helmet` para cabeçalhos HTTP de segurança.
- `@fastify/cors` restrito à origem configurada em `CORS_ORIGIN`.
- `@fastify/rate-limit` global somado ao controle por API Key.
- Validação estrita de entrada com **Zod** em todas as rotas.
- Consultas parametrizadas via **Prisma ORM** (proteção nativa contra SQL Injection).
- Documentação interativa OpenAPI/Swagger disponível em `/docs`.
