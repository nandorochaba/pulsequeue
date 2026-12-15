# PulseQueue

Plataforma SaaS de gerenciamento de filas, processamento assíncrono, webhooks assinados com HMAC-SHA256 e notificações.

## Estrutura do Monorepo

- `apps/api`: servidor REST em Fastify, validação Zod, Swagger/OpenAPI, Helmet, CORS e rate limiting.
- `apps/worker`: consumidor BullMQ conectado ao Redis com controle de concorrência, backoff exponencial e encaminhamento para DLQ.
- `apps/dashboard`: painel administrativo em React, TypeScript, Vite, Tailwind CSS, TanStack Query e Recharts.
- `packages/shared`: tipos, contratos Zod, cálculo de backoff exponencial e logger estruturado em JSON.
- `packages/config`: carregamento e validação de variáveis de ambiente.
- `packages/database`: modelagem Prisma para PostgreSQL com migrations versionadas.

## Como iniciar localmente (com Docker)

```bash
cp .env.example .env
npm install
docker compose up -d postgres redis
npm run db:generate
npm run db:migrate
npm run dev
```
