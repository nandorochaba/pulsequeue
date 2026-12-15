# PulseQueue

Plataforma SaaS de gerenciamento de filas, processamento assíncrono, Dead Letter Queue, webhooks assinados com HMAC-SHA256, notificações assíncronas e observabilidade operacional em tempo real.

![PulseQueue — Visão Geral do Dashboard](docs/assets/dashboard-overview.png)

## Apresentação do Sistema

O **PulseQueue** foi projetado para cenários reais de mensageria e automação de backend. Ele combina **BullMQ + Redis** para processamento assíncrono de alta vazão com **PostgreSQL + Prisma ORM** para persistência transacional, auditoria, idempotência e histórico completo, expostos por uma **API REST Fastify** e um **Dashboard React** com atualizações em tempo real via **Server-Sent Events (SSE)**.

### Módulos da Interface (Filas, Jobs, Detalhes do Job, Webhooks e DLQ)

![PulseQueue — Módulos Operacionais](docs/assets/dashboard-modules.png)

### Principais capacidades

- **Motor de filas (BullMQ + Redis)**: concorrência configurável por fila, prioridades, agendamento (`delayMs`), pausa/retomada e limpeza.
- **Retry com backoff exponencial**: tentativas máximas, intervalo inicial, multiplicador e limite máximo por fila.
- **Dead Letter Queue (DLQ)**: encaminhamento automático após esgotar tentativas, preservando payload e histórico de erros, com reprocessamento individual ou em lote.
- **Idempotência transacional**: chaves protegidas contra concorrência via `UNIQUE (project_id, scope, key)` no PostgreSQL.
- **Webhooks com HMAC-SHA256 e proteção anti-SSRF**: assinatura com timestamp, janela anti-replay (`timingSafeEqual`), validação DNS prévia contra IPs privados/metadata, bloqueio de redirecionamentos, controle de timeout, histórico de entregas HTTP e rotação de segredos.
- **Notificações assíncronas**: arquitetura extensível com adaptador SMTP para e-mail e adaptador HTTP/Webhook/WhatsApp.
- **Segurança e isolamento multi-tenant**: autenticação JWT (`scrypt`), lockout anti-força-bruta, API Keys com prefixo e hash SHA-256, escopos granulares, rate limiting, Helmet CSP, validação Zod contra prototype pollution e 49 testes automatizados (incluindo 27 de regressão de segurança).
- **Dashboard SaaS com 10 módulos**: Visão geral, Filas, Jobs, Webhooks, Dead Letter Queue, Logs, Métricas (p50/p95/p99), API Keys, Projetos e Configurações.

## Stack tecnológica

- **Backend**: Node.js, TypeScript (`strict`), Fastify, Zod, OpenAPI/Swagger, BullMQ, ioredis
- **Banco de dados**: PostgreSQL 16, Prisma ORM, migrations versionadas
- **Frontend**: React 18, TypeScript, Vite, Tailwind CSS, Lucide React, TanStack Query, Recharts
- **Infraestrutura e segurança**: Docker, Docker Compose (non-root + rede interna), Nginx com CSP, Vitest, GitHub Actions

## Estrutura do projeto

```text
pulsequeue/
├── apps/
│   ├── api/          # API REST Fastify, SSE, Auth, OpenAPI
│   ├── worker/       # Consumidor BullMQ, DLQ, webhooks e notificações
│   └── dashboard/    # Interface administrativa React + Tailwind
├── packages/
│   ├── database/     # Schema Prisma, migrations e seed de demonstração
│   ├── shared/       # Criptografia, HMAC, anti-SSRF, sanitização, Zod schemas, métricas e logs
│   └── config/       # Validação de variáveis de ambiente
├── infrastructure/
│   └── docker/       # Dockerfiles multi-stage non-root e Nginx CSP
├── docs/
│   ├── assets/       # Capturas da interface
│   └── security/     # Auditoria AppSec, Threat Model, Vulnerabilidades e Checklist
├── tests/            # Suítes de regressão de segurança e integração PostgreSQL + Redis
├── docker-compose.yml
└── render.yaml
```

## Deploy em Nuvem

### Opção 1 — Deploy completo (PostgreSQL + Redis + API + Worker + Dashboard) via Render Blueprint

O repositório inclui [`render.yaml`](render.yaml) pronto para provisionar toda a stack:

1. Acesse [dashboard.render.com/blueprints](https://dashboard.render.com/blueprints) e clique em **New Blueprint Instance**.
2. Conecte o repositório `nandorochaba/PulseQueue`.
3. Preencha `CORS_ORIGIN` (URL do dashboard), `VITE_API_URL` (URL da API) e compartilhe o mesmo `JWT_SECRET` entre API e Worker.

### Opção 2 — Dashboard na Vercel + Backend na Render/Railway

O frontend em `apps/dashboard` possui [`vercel.json`](apps/dashboard/vercel.json) configurado com rewrites SPA e headers de segurança. Basta importar o repositório na Vercel com **Root Directory** = `apps/dashboard` e definir `VITE_API_URL`.

## Como executar localmente com Docker Compose

1. Copie o arquivo de variáveis de ambiente e defina senhas fortes para `POSTGRES_PASSWORD`, `REDIS_PASSWORD` e `JWT_SECRET`:

```bash
cp .env.example .env
```

2. Suba todos os serviços (PostgreSQL, Redis autenticado, API, Worker e Dashboard):

```bash
docker compose up --build -d
```

3. Aplique as migrations e popule o ambiente de demonstração:

```bash
docker compose exec api npm run db:migrate
docker compose exec api npm run db:seed
```

4. Acesse os serviços:

- **Dashboard**: `http://localhost:5173`
- **API REST**: `http://localhost:3333`
- **Documentação OpenAPI (Swagger)**: `http://localhost:3333/docs`
- **Healthcheck**: `http://localhost:3333/health`

### Credenciais de demonstração (após `db:seed`)

- **E-mail**: `admin@exemplo.com.br`
- **Senha**: `PulseQueue@2026`
- **Projetos pré-criados**: `Sanyr Automations` e `Demo Commerce`

## Desenvolvimento local e testes

```bash
npm install
npm run db:generate
npm run build
npm run typecheck
npm test
```

Para executar a suíte de integração real com PostgreSQL e Redis ativos:

```bash
RUN_INTEGRATION_TESTS=true npm test
```

## Documentação técnica e segurança

- [Arquitetura e separação Redis/PostgreSQL](docs/architecture.md)
- [Autenticação, API Keys e segurança](docs/api-and-auth.md)
- [Motor de filas, retry exponencial, DLQ e idempotência](docs/queues-retry-dlq.md)
- [Webhooks e assinatura HMAC-SHA256](docs/webhooks-hmac.md)
- [Auditoria de Segurança (AppSec & Hardening)](docs/security/SECURITY_AUDIT.md)
- [Política de Segurança](SECURITY.md)
