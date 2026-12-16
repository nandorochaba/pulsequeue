# PulseQueue — Documento Completo de Arquitetura

O **PulseQueue** é uma plataforma SaaS full-stack para gerenciamento de filas assíncronas, processamento distribuído de jobs, Dead Letter Queue (DLQ), entrega de webhooks assinados com HMAC-SHA256, notificações assíncronas e observabilidade operacional em tempo real.

- **Repositório**: [github.com/nandorochaba/pulsequeue](https://github.com/nandorochaba/pulsequeue)
- **Dashboard em produção (Vercel)**: [pulsequeue-sigma.vercel.app](https://pulsequeue-sigma.vercel.app)
- **API REST & OpenAPI Swagger (Render)**: [pulsequeue-api-ikmr.onrender.com/docs](https://pulsequeue-api-ikmr.onrender.com/docs)
- **Healthcheck de produção**: [pulsequeue-api-ikmr.onrender.com/health](https://pulsequeue-api-ikmr.onrender.com/health)

## 1. Visão Geral e Arquitetura de Componentes

A arquitetura separa o plano de controle HTTP (API REST + SSE) do plano de execução assíncrona (Workers BullMQ), utilizando o **PostgreSQL 16** como fonte durável de verdade e o **Redis** como broker de baixa latência para filas, estado de revogação de sessões e rate limiting.

```mermaid
flowchart LR
    subgraph Clients["Clientes e Interface"]
        Dash["Dashboard React (Vercel SPA)"]
        Ext["Clientes API (x-api-key)"]
    end

    subgraph Control["Plano de Controle (apps/api)"]
        API["API Fastify (37 rotas REST + SSE)"]
        Auth["Auth JWT / API Keys / RBAC"]
        Idem["Idempotência Transacional"]
        QM["QueueManager (BullMQ)"]
    end

    subgraph Data["Camada de Dados e Mensageria"]
        PG[("PostgreSQL 16 + Prisma (15 entidades)")]
        Redis[("Redis 8 (BullMQ + Auth State)")]
    end

    subgraph Execution["Plano de Execução (apps/worker)"]
        Worker["Worker Assíncrono (BullMQ)"]
        SSRF["Guarda Anti-SSRF + HMAC-SHA256"]
        Adapters["Adaptadores SMTP / HTTP"]
    end

    subgraph Targets["Destinos Externos"]
        WH["Endpoints de Webhook"]
        Notif["Provedores E-mail / HTTP"]
    end

    Dash -->|"HTTPS REST + SSE"| API
    Ext -->|"HTTPS REST + Idempotency-Key"| API
    API --> Auth
    Auth --> PG
    Auth --> Redis
    API --> Idem
    Idem --> PG
    API --> QM
    QM --> Redis
    Redis -->|"Consumo concorrente"| Worker
    Worker -->|"Status, Attempts, DLQ, Audit"| PG
    Worker --> SSRF
    SSRF -->|"POST assinado + redirect manual"| WH
    Worker --> Adapters
    Adapters --> Notif
```

## 2. Topologia do Monorepo e Responsabilidade dos Serviços

| Pacote / Diretório | Tecnologias Principais | Responsabilidade Arquitetural |
| --- | --- | --- |
| `apps/api` | Node.js 20, TypeScript strict, Fastify, Zod, Swagger, BullMQ, ioredis | API REST com 37 endpoints em 9 módulos (`auth`, `organizations`, `api-keys`, `queues`, `jobs`, `dlq`, `webhooks`, `notifications`, `metrics`), stream SSE, isolamento multi-tenant e rate limiting. |
| `apps/worker` | Node.js 20, TypeScript strict, BullMQ, ioredis, Prisma | Consumidor assíncrono que sincroniza filas ativas a cada 10s, executa jobs, aplica backoff exponencial, registra tentativas, encaminha falhas definitivas à DLQ e entrega webhooks/notificações. |
| `apps/dashboard` | React 18, TypeScript, Vite, Tailwind CSS, TanStack Query, Recharts | SPA administrativa com 10 módulos operacionais (Visão geral, Filas, Jobs, Webhooks, DLQ, Logs, Métricas, API Keys, Projetos e Configurações) e atualização em tempo real via SSE. |
| `packages/database` | PostgreSQL 16, Prisma ORM | Schema relacional com 15 entidades e 6 enums, migrations SQL versionadas e seed idempotente de demonstração. |
| `packages/shared` | TypeScript, Node Crypto, Zod | Schemas Zod, criptografia (`scrypt`, JWT HS256, AES-256-GCM, HMAC-SHA256), proteção anti-SSRF, sanitização contra prototype pollution, backoff exponencial, percentis de latência e logger JSON com redação de segredos. |
| `packages/config` | TypeScript, Zod | Validação centralizada de variáveis de ambiente com suporte a `REDIS_URL`, `PORT` e fail-fast para `JWT_SECRET` em produção. |
| `infrastructure/docker` e `scripts/` | Docker multi-stage non-root, Nginx unprivileged, Node.js | Imagens endurecidas para `docker-compose.yml`, blueprint `render.yaml` e supervisor `scripts/start-render.mjs` para execução combinada no plano gratuito da Render. |

## 3. Fluxos Ponta a Ponta

### 3.1 Enfileiramento Idempotente, Processamento, Retry e DLQ

Toda requisição HTTP recebe ou propaga o cabeçalho `x-correlation-id` (sanitizado contra log injection), persistido em jobs, eventos, notificações, logs de auditoria e cabeçalhos enviados a serviços externos.

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente API / Dashboard
    participant A as API Fastify
    participant P as PostgreSQL (Prisma)
    participant R as Redis (BullMQ)
    participant W as Worker Assíncrono

    C->>A: POST /api/v1/projects/:id/jobs (Idempotency-Key + Payload)
    A->>A: Valida Auth, Escopo, Zod, Prototype Pollution (<= 64 KB)
    A->>P: Transação UNIQUE (project_id, scope, key) + cria Job (WAITING)
    alt Chave já processada (concorrência ou replay)
        P-->>A: Retorna resposta persistida (replayed=true)
        A-->>C: 200 OK (sem duplicar job)
    else Nova chave
        A->>R: Enfileira em pq_<projectId[0..8]>_<queueSlug>
        A-->>C: 201 Created (job + x-correlation-id)
        R->>W: Entrega job para execução concorrente
        W->>P: Atualiza Job=ACTIVE e cria JobAttempt
        alt Execução bem-sucedida
            W->>P: Job=COMPLETED + durationMs + result
        else Falha com tentativas restantes
            W->>P: Job=WAITING_RETRY + registra erro em JobAttempt
            W->>R: Reagenda com backoff exponencial
        else Tentativas esgotadas (attempts >= maxAttempts)
            W->>P: Job=FAILED + cria registro em DeadLetterJob (DLQ)
        end
    end
```

### 3.2 Entrega de Webhooks Assinados (HMAC-SHA256 + Anti-SSRF)

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente / Sistema
    participant A as API Fastify
    participant P as PostgreSQL
    participant R as Redis (BullMQ)
    participant W as Worker (Webhook Adapter)
    participant E as Endpoint Externo

    C->>A: POST /api/v1/projects/:id/webhooks/events
    A->>P: Cria WebhookEvent + WebhookDelivery (PENDING)
    A->>R: Enfileira em pq_<projectId[0..8]>_webhook-deliveries
    A-->>C: 202 Accepted
    R->>W: Consome tarefa de entrega
    W->>P: Busca WebhookEndpoint ativo e secretEnc
    W->>W: Descriptografa segredo (AES-256-GCM)
    W->>W: Valida URL + DNS lookup (bloqueia IPs privados, loopback, IPv6 local, 169.254.169.254)
    W->>W: Gera assinatura HMAC-SHA256 sobre timestamp + payload bruto
    W->>E: POST com X-PulseQueue-Signature, X-PulseQueue-Timestamp, redirect=manual, timeout
    E-->>W: HTTP Status + Body (leitura limitada a 64 KB)
    W->>P: Atualiza WebhookDelivery (SUCCESS ou PENDING/FAILED + latência)
```

## 4. Estratégia de Persistência: PostgreSQL vs. Redis

| Aspecto | PostgreSQL 16 (Prisma ORM) | Redis 8 (BullMQ + Auth State) |
| --- | --- | --- |
| **Papel arquitetural** | Fonte durável de verdade (System of Record) | Broker de filas de alta vazão e estado efêmero com TTL |
| **Dados armazenados** | Usuários, organizações, projetos, API Keys (hash), filas, jobs, tentativas, DLQ, idempotência, webhooks, notificações e auditoria | Filas BullMQ (locks, delays, prioridades, retries), blacklist de logout, lockout de login, rate limit de API Keys e tokens de reset de senha |
| **Política de durabilidade** | Transações ACID, chaves estrangeiras e índices compostos | `maxmemory-policy noeviction` (impede perda silenciosa de jobs por despejo de memória) |
| **Justificativa** | Consistência forte, consultas analíticas/filtros e rastreabilidade completa | Baixa latência para agendamento, concorrência e coordenação distribuída |

### Modelo de Dados (15 Entidades e 6 Enums)

```mermaid
erDiagram
    User ||--o{ OrganizationMember : "pertence"
    Organization ||--o{ OrganizationMember : "possui"
    Organization ||--o{ Project : "agrupa"
    Organization ||--o{ AuditLog : "registra"
    Project ||--o{ ApiKey : "emite"
    Project ||--o{ Queue : "gerencia"
    Project ||--o{ IdempotencyKey : "garante"
    Project ||--o{ WebhookEndpoint : "configura"
    Project ||--o{ WebhookEvent : "dispara"
    Project ||--o{ NotificationEvent : "agenda"
    Project ||--o{ AuditLog : "audita"
    Queue ||--o{ Job : "enfileira"
    Queue ||--o{ DeadLetterJob : "isola falhas"
    Job ||--o{ JobAttempt : "histórico"
    WebhookEndpoint ||--o{ WebhookDelivery : "recebe"
    WebhookEvent ||--o{ WebhookDelivery : "gera"
```

- **Enums**: `OrgRole` (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`), `QueueStatus` (`ACTIVE`, `PAUSED`), `JobStatus` (`WAITING`, `ACTIVE`, `COMPLETED`, `FAILED`, `DELAYED`, `WAITING_RETRY`), `DeliveryStatus` (`PENDING`, `SUCCESS`, `FAILED`, `DEAD`), `NotificationChannel` (`EMAIL`, `WEBHOOK`, `WHATSAPP`, `HTTP`) e `NotificationStatus` (`QUEUED`, `SENT`, `FAILED`).

## 5. Motor de Filas, Retry Exponencial e Dead Letter Queue (DLQ)

- **Isolamento por projeto no Redis**: cada fila de negócio recebe a chave `pq_<projectId[0..8]>_<slug>`, além de 4 filas internas dedicadas por projeto (`webhook-deliveries`, `email-notifications`, `whatsapp-messages`, `notification-http`).
- **Backoff exponencial**: configurável por fila (`maxAttempts`, `initialDelayMs`, `multiplier`, `maxDelayMs`).
- **Reprocessamento seguro da DLQ**: `POST /dlq/:dlqId/reprocess` e `POST /dlq/reprocess-batch` criam um novo `Job` e marcam `reprocessedAt` dentro de transação. Caso o enfileiramento no Redis falhe, a API executa rollback lógico (`reprocessedAt = null` e `Job.status = FAILED`) e responde `503`, evitando jobs órfãos em `WAITING`.
- **Limpeza controlada**: `DELETE /api/v1/projects/:projectId/dlq` remove apenas itens já reprocessados (`reprocessedAt != null`), exigindo `?all=true` explícito para limpeza total.

## 6. Arquitetura de Segurança (AppSec & Hardening)

- **Autenticação e sessões**: senhas com `scrypt` + salt aleatório; JWT HS256 com TTL configurável (`SESSION_TTL_HOURS`); verificação de conta ativa (`isActive && deletedAt === null`); revogação de logout (com TTL restante), lockout anti-força-bruta (5 falhas em 15 min -> `429` + `Retry-After`) e rate limit de API Keys persistidos no Redis.
- **Recuperação de senha**: `POST /api/v1/auth/forgot-password` gera token criptográfico de 32 bytes (armazenado como hash SHA-256 com TTL de 15 min) retornando resposta constante anti-enumeração; `POST /api/v1/auth/reset-password` valida política de senha forte e consome o token atomicamente uma única vez.
- **Autorização multi-tenant e API Keys**: `assertProjectAccess` valida UUID, existência do projeto e vínculo do usuário (`OrganizationMember`) ou escopo da API Key (`queues:read`, `queues:write`, `jobs:read`, `jobs:write`, `dlq:manage`, `webhooks:read`, `webhooks:write`). Rotas administrativas (`DELETE /projects/:projectId` e gestão de API Keys) exigem sessão de usuário e bloqueiam API Keys por padrão.
- **Proteção de entrada, transporte e segredos**: `bodyLimit` de 128 KB no Fastify, payload JSON limitado a 64 KB e profundidade 8, bloqueio de prototype pollution (`__proto__`, `constructor`, `prototype`), Helmet com CSP, CORS restrito por `CORS_ORIGIN` (incluindo cabeçalhos explícitos no SSE com `reply.hijack()`), validação fail-fast de `JWT_SECRET` em `NODE_ENV=production` (mínimo 32 caracteres e proibido usar valor padrão), e redação recursiva de segredos em logs JSON (`pq_live_*`, `whsec_*`, `Bearer`, JWTs).

## 7. Arquitetura do Front-end (Dashboard SaaS)

- SPA em React 18, TypeScript, Vite, Tailwind CSS, TanStack Query e Recharts com **10 módulos operacionais**.
- Token de sessão armazenado em `sessionStorage` (evitando persistência em `localStorage`).
- **Resiliência para cold start e reconexão**: `meQuery` executa retries em falhas transitórias e só encerra a sessão em `HTTP 401`; `subscribeProjectStream` reconecta o stream SSE com backoff exponencial (3s até 30s), interrompendo apenas em `401`/`403`.
- Cabeçalhos de segurança na borda via `apps/dashboard/vercel.json` (`Strict-Transport-Security`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy` e `Permissions-Policy`) com rewrites SPA.

## 8. Observabilidade, Testes e CI/Segurança

- **Métricas**: cálculo de `avgLatencyMs`, `p50`, `p95`, `p99`, taxa de sucesso/falha, throughput por minuto, saúde por fila (`Saudável` / `Atenção`) e série temporal em blocos de 4h.
- **Suíte de testes (Vitest)**: **52 testes automatizados passando** (incluindo **30 testes de regressão de segurança** em `tests/security/hardening.test.ts`), além de 2 testes de integração real com PostgreSQL e Redis habilitados via `RUN_INTEGRATION_TESTS=true`.
- **Pipeline GitHub Actions (`.github/workflows/security.yml`)**: build completo, `tsc --noEmit` (strict), `npm test`, `npm audit` e varredura de segredos com Gitleaks (`fetch-depth: 0` + `.gitleaks.toml`).

## 9. Topologia de Infraestrutura e Deploy

```mermaid
flowchart TB
    subgraph Prod["Produção em Nuvem (Vercel + Render Free Tier)"]
        V["Vercel Edge — Dashboard SPA (HTTPS + Security Headers)"]
        subgraph Render["Render (Região Oregon — Rede Interna)"]
            Web["Web Service Node.js (scripts/start-render.mjs)"]
            ApiP["Processo API Fastify (:10000)"]
            WrkP["Processo Worker BullMQ (Auto-restart)"]
            PGCloud[("Render PostgreSQL 16")]
            KVCloud[("Render Key Value / Redis 8")]
            Web --- ApiP
            Web --- WrkP
            ApiP --> PGCloud
            ApiP --> KVCloud
            WrkP --> PGCloud
            WrkP --> KVCloud
        end
        V -->|"CORS + SSE + REST"| ApiP
    end

    subgraph Local["Self-Hosted / Local (Docker Compose Endurecido)"]
        Nginx["Nginx Unprivileged (:8080 + CSP)"]
        subgraph Net["Rede Interna Isolada (pulsequeue_internal)"]
            ApiC["Container API (USER node)"]
            WrkC["Container Worker (USER node)"]
            PGC[("PostgreSQL 16 (sem porta pública)")]
            RedC[("Redis (--requirepass + noeviction)")]
            ApiC --> PGC
            ApiC --> RedC
            WrkC --> PGC
            WrkC --> RedC
        end
        Nginx --> ApiC
    end
```

## 10. Caminho de Evolução para Alta Escala

1. **Desacoplamento horizontal do Worker**: mover `apps/worker` para réplicas independentes (Background Workers dedicados) com autoscaling baseado no tamanho das filas no Redis.
2. **Telemetria padronizada**: exportar métricas em formato Prometheus (`/metrics`) e traces distribuídos via OpenTelemetry (OTLP) além do stream SSE.
3. **Row-Level Security (RLS) no PostgreSQL**: complementar o controle de acesso da API com políticas RLS nativas por `organization_id` e `project_id`.
4. **Particionamento e retenção**: aplicar particionamento temporal em `jobs`, `job_attempts`, `webhook_deliveries` e `audit_logs` com política automatizada de arquivamento.
