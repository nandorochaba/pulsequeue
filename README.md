# PulseQueue

Plataforma SaaS de gerenciamento de filas, processamento assíncrono, Dead Letter Queue, webhooks assinados com HMAC-SHA256, notificações assíncronas e observabilidade operacional em tempo real.

[![Security & CI](https://github.com/nandorochaba/PulseQueue/actions/workflows/security.yml/badge.svg)](https://github.com/nandorochaba/PulseQueue/actions/workflows/security.yml)
[![Demo Online](https://img.shields.io/badge/demo-Vercel-000000?logo=vercel&logoColor=white)](https://pulsequeue-sigma.vercel.app)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **Demo online (Dashboard)**: [pulsequeue-sigma.vercel.app](https://pulsequeue-sigma.vercel.app)  
> O frontend SPA está publicado na Vercel; a stack completa (PostgreSQL, Redis, API Fastify e Worker BullMQ) pode ser executada localmente via Docker Compose ou provisionada na nuvem com [`render.yaml`](render.yaml).

![PulseQueue — Visão Geral do Dashboard em produção](docs/screenshots/01-visao-geral.png)

## Apresentação do Sistema

O **PulseQueue** foi projetado para cenários reais de mensageria e automação de backend. Ele combina **BullMQ + Redis** para processamento assíncrono de alta vazão com **PostgreSQL + Prisma ORM** para persistência transacional, auditoria, idempotência e histórico completo, expostos por uma **API REST Fastify** e um **Dashboard React** com atualizações em tempo real via **Server-Sent Events (SSE)**.

### Capturas reais da aplicação em produção

#### Gestão de Filas
![PulseQueue — Gestão de Filas](docs/screenshots/02-filas.png)

#### Jobs e Execuções Assíncronas
![PulseQueue — Jobs e Execuções Assíncronas](docs/screenshots/03-jobs.png)

#### Webhooks (HMAC-SHA256) e Histórico de Entregas
![PulseQueue — Webhooks e Histórico de Entregas](docs/screenshots/04-webhooks.png)

#### Dead Letter Queue (DLQ)
![PulseQueue — Dead Letter Queue](docs/screenshots/05-dead-letter-queue.png)

#### Métricas Operacionais (Latência p50/p95/p99 e Volume por Fila)
![PulseQueue — Métricas Operacionais](docs/screenshots/06-metricas.png)

#### Logs Estruturados e Auditoria
![PulseQueue — Logs Estruturados](docs/screenshots/07-logs.png)

## Arquitetura

```mermaid
flowchart LR
    Client["Clientes API / Dashboard React"] -->|REST + SSE| API["API Fastify (Auth, RBAC, Zod)"]
    API -->|Transações e Idempotência| PG[("PostgreSQL 16 + Prisma")]
    API -->|Enfileiramento| Redis[("Redis + BullMQ")]
    Redis -->|Consumo concorrente| Worker["Worker Assíncrono"]
    Worker -->|Status, Logs e Métricas| PG
    Worker -->|Falhas esgotadas| DLQ["Dead Letter Queue"]
    Worker -->|HMAC-SHA256 + Anti-SSRF| WH["Webhooks Externos"]
    Worker -->|SMTP / HTTP| Notif["Notificações"]
```

## Decisões de Engenharia e Segurança

- **Separação de responsabilidades (Redis vs. PostgreSQL)**: o Redis/BullMQ atua como broker de baixa latência para agendamento, concorrência e retry, enquanto o PostgreSQL é a fonte da verdade para histórico, auditoria e estado persistente dos jobs.
- **Idempotência resistente a corrida**: requisições concorrentes com a mesma chave são arbitradas no PostgreSQL por meio da restrição `UNIQUE (project_id, scope, key)` dentro de transação, evitando execução duplicada.
- **Webhooks seguros contra replay e SSRF**: entregas assinadas com HMAC-SHA256 + timestamp (`timingSafeEqual`), validação DNS prévia contra IPs privados/loopback/metadata em nuvem, bloqueio de redirecionamentos (`redirect: "manual"`) e leitura limitada de resposta.
- **Hardening auditado e testado**: 9 vulnerabilidades auditadas e corrigidas em código (isolamento multi-tenant, proteção contra SSRF/DNS rebinding e prototype pollution, lockout anti-força-bruta, redação de segredos em logs, containers non-root e rede interna no Docker), cobertas por **58 testes automatizados** (incluindo 36 de regressão de segurança) e pipeline CI com Gitleaks e `npm audit`.

## Exemplo rápido via API

Enfileirando um job com autenticação por API Key e chave de idempotência:

```bash
curl -X POST http://localhost:3333/api/v1/projects/<PROJECT_ID>/jobs \
  -H "Content-Type: application/json" \
  -H "x-api-key: <SUA_API_KEY>" \
  -H "Idempotency-Key: order-98421-confirmation" \
  -d '{
    "queueId": "<QUEUE_ID>",
    "name": "order.confirmed",
    "priority": 2,
    "payload": {
      "orderId": "98421",
      "customerEmail": "cliente@exemplo.com.br"
    }
  }'
```

## Principais capacidades

- **Motor de filas (BullMQ + Redis)**: concorrência configurável por fila, prioridades, agendamento (`delayMs`), pausa/retomada e limpeza.
- **Retry com backoff exponencial**: tentativas máximas, intervalo inicial, multiplicador e limite máximo por fila.
- **Dead Letter Queue (DLQ)**: encaminhamento automático após esgotar tentativas, preservando payload e histórico de erros, com reprocessamento individual ou em lote.
- **Webhooks com HMAC-SHA256**: histórico de entregas HTTP, controle de timeout, proteção anti-SSRF e rotação de segredos por endpoint.
- **Notificações assíncronas**: arquitetura extensível com adaptador SMTP para e-mail e adaptador HTTP/Webhook/WhatsApp.
- **Segurança multi-tenant**: autenticação JWT (`scrypt`), lockout anti-força-bruta, API Keys com prefixo e hash SHA-256, escopos granulares, rate limiting, Helmet CSP e validação Zod estrita.
- **Dashboard SaaS com 10 módulos**: Visão geral, Filas, Jobs, Webhooks, Dead Letter Queue, Logs, Métricas (p50/p95/p99), API Keys, Projetos e Configurações.

## Stack tecnológica

- **Backend**: Node.js, TypeScript (`strict`), Fastify v5, Zod v4, OpenAPI/Swagger, BullMQ v6, ioredis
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
│   ├── screenshots/  # Capturas reais da aplicação em produção (PNG)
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

- [Arquitetura e separação Redis/PostgreSQL (Markdown)](docs/architecture.md)
- [Guia Visual de Arquitetura — PDF (`v1.1.0`)](docs/PulseQueue-Arquitetura-v1.1.0.pdf)
- [Autenticação, API Keys e segurança](docs/api-and-auth.md)
- [Motor de filas, retry exponencial, DLQ e idempotência](docs/queues-retry-dlq.md)
- [Webhooks e assinatura HMAC-SHA256](docs/webhooks-hmac.md)
- [Auditoria de Segurança (AppSec & Hardening)](docs/security/SECURITY_AUDIT.md)
- [Histórico de Versões (CHANGELOG)](CHANGELOG.md)
- [Política de Segurança](SECURITY.md)

## Licença e Autor

Distribuído sob a licença [MIT](LICENSE).  
Desenvolvido por **Nando Rocha** — [GitHub](https://github.com/nandorochaba).
