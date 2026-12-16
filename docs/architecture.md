# PulseQueue — Documentação de Arquitetura do Sistema (`v1.1.0`)

> **Controle Documental**
> - **Versão:** `v1.1.0` (Tag Git `v1.1.0` · Baseline anterior `v1.0.0`)
> - **Última atualização:** `2026-12-16`
> - **Status de segurança:** Auditado (`PQ-AUD-01` a `PQ-AUD-09` corrigidos) · **0 vulnerabilidades** em produção (`npm audit --omit=dev`)
> - **Versão visual em PDF:** [`PulseQueue-Arquitetura-v1.1.0.pdf`](PulseQueue-Arquitetura-v1.1.0.pdf)
> - **Referências complementares:** [README.md](../README.md) · [CHANGELOG.md](../CHANGELOG.md) · [SECURITY.md](../SECURITY.md) · [Auditoria AppSec](security/SECURITY_AUDIT.md)
> - **Dashboard publicado (Vercel):** [pulsequeue-sigma.vercel.app](https://pulsequeue-sigma.vercel.app) · **Healthcheck (Render):** [pulsequeue-api-ikmr.onrender.com/health](https://pulsequeue-api-ikmr.onrender.com/health)

O **PulseQueue** é uma plataforma SaaS multi-tenant para gerenciamento de filas assíncronas, processamento distribuído de jobs, Dead Letter Queue (DLQ), entrega de webhooks assinados com HMAC-SHA256, notificações assíncronas e observabilidade operacional em tempo real via Server-Sent Events (SSE).

---

## 1. Visão Geral e Arquitetura de Componentes

A arquitetura separa o **plano de controle HTTP** (`apps/api`) do **plano de execução assíncrona** (`apps/worker`), usando o **PostgreSQL 16** como fonte durável de verdade e o **Redis 8 (`noeviction`)** como broker de baixa latência para filas BullMQ, rate limiting distribuído e estado volátil de autenticação.

```mermaid
flowchart LR
    subgraph Clients["1. Clientes e Interface"]
        Dash["Dashboard React 18 (Vercel SPA)"]
        Ext["Clientes API (x-api-key + Idempotency-Key)"]
    end

    subgraph Control["2. Plano de Controle (apps/api)"]
        API["API Fastify v5 (43 rotas REST + SSE)"]
        Auth["Auth JWT (tokenVersion) / API Keys / RBAC"]
        Idem["Idempotência Transacional (UNIQUE)"]
        QM["QueueManager (pq_user_* / pq_sys_*)"]
    end

    subgraph Data["3. Dados e Broker"]
        PG[("PostgreSQL 16 + Prisma\n15 entidades · 6 enums · 2 migrations")]
        Redis[("Redis 8 (noeviction)\nBullMQ v6 · Rate Limit · Auth State")]
    end

    subgraph Execution["4. Plano de Execução (apps/worker)"]
        Worker["Worker BullMQ v6\nHandlers isolados user vs. sys"]
        SSRF["Undici Agent Anti-SSRF (sem TOCTOU)\n+ AES-256-GCM + HMAC-SHA256"]
        Adapters["Adaptadores SMTP / HTTP / WhatsApp"]
    end

    subgraph Targets["5. Destinos Externos"]
        WH["Endpoints de Webhook"]
        Notif["Provedores E-mail / HTTP"]
    end

    Dash -->|"HTTPS REST + SSE"| API
    Ext -->|"HTTPS REST"| API
    API --> Auth
    Auth --> PG
    Auth --> Redis
    API --> Idem
    Idem --> PG
    API --> QM
    QM --> Redis
    Redis -->|"Consumo concorrente"| Worker
    Worker -->|"Filtro projectId + deletedAt=null"| PG
    Worker --> SSRF
    SSRF -->|"POST assinado + redirect=manual"| WH
    Worker --> Adapters
    Adapters --> Notif
```

---

## 2. Topologia do Monorepo e Stack Tecnológica (`v1.1.0`)

Monorepo TypeScript em modo `strict` (`TypeScript 5.7.3`, `Node.js 20+`) organizado em aplicações executáveis (`apps/`) e pacotes compartilhados (`packages/`):

| Pacote / Diretório | Tecnologias e Versões (`v1.1.0`) | Responsabilidade Arquitetural |
| --- | --- | --- |
| `apps/api` | Fastify `^5.12.10`, Zod `^4.6.7`, BullMQ `^6.7.15`, `@fastify/cors ^11.4.3`, `@fastify/helmet ^13.2.1`, `@fastify/rate-limit ^11.3.0`, `@fastify/swagger ^9.10.0`, `ioredis ^5.4.2` | API REST com **43 rotas** (`41` em 9 módulos: `auth`, `organizations`, `api-keys`, `queues`, `jobs`, `dlq`, `webhooks`, `notifications`, `metrics/logs/stream` + `/health` e `/api/v1/info`). Swagger `/docs` ativo apenas fora de produção. |
| `apps/worker` | Node.js `20`, BullMQ `^6.7.15`, `ioredis ^5.4.2`, Prisma `5.22` | Consumidor assíncrono que sincroniza filas ativas a cada 10s, encerra workers órfãos, isola filas `pq_user_*` de `pq_sys_*`, aplica backoff exponencial, grava `JobAttempt`, move falhas à DLQ e entrega webhooks/notificações. |
| `apps/dashboard` | React `18.3.1`, Vite `5.4.14`, Tailwind `3.4.17`, TanStack Query `5.62.0`, Recharts `2.15.0` | SPA administrativa com **10 módulos operacionais** (Visão geral, Filas, Jobs, Webhooks, DLQ, Logs, Métricas, API Keys, Projetos e Configurações), SSE em tempo real e zero credenciais hardcoded em produção. |
| `packages/database` | PostgreSQL `16`, Prisma ORM `5.22.0` | Schema relacional com **15 entidades**, **6 enums**, **2 migrations SQL** (`0001_init`, `0002_security_hardening`) e seed opt-in (`SEED_DEMO_ADMIN=true`). |
| `packages/shared` | TypeScript `5.7.3`, Node Crypto, Zod `^4.6.7` | Schemas Zod v4, `scrypt`, JWT HS256, AES-256-GCM (chave de webhook separada), HMAC-SHA256, Undici Agent anti-SSRF sem TOCTOU, bloqueio de prototype pollution, backoff exponencial, percentis e logger JSON com redação. |
| `packages/config` | TypeScript `5.7.3`, Zod `^4.6.7` | Validação centralizada de variáveis de ambiente (`REDIS_URL`, `PORT`, `TRUST_PROXY`, `WEBHOOK_ENCRYPTION_KEY`, fail-fast de `JWT_SECRET` em produção). |
| `infrastructure/` e `scripts/` | Docker multi-stage (`npm ci --omit=dev`), Nginx unprivileged, Node.js | Containers non-root, rede interna isolada, `REDISCLI_AUTH` no `docker-compose.yml`, blueprint `render.yaml` e supervisor `scripts/start-render.mjs`. |

---

## 3. Fluxos Ponta a Ponta

### 3.1 Enfileiramento Idempotente, Execução Isolada, Retry e DLQ

Toda requisição recebe ou propaga `x-correlation-id` (sanitizado contra log injection), persistido em jobs, eventos, notificações, logs de auditoria e cabeçalhos externos.

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente API / Dashboard
    participant A as API Fastify v5
    participant P as PostgreSQL (Prisma)
    participant R as Redis 8 (BullMQ v6)
    participant W as Worker (pq_user_*)

    C->>A: POST /api/v1/projects/:id/jobs (Idempotency-Key + Payload)
    A->>A: Auth (JWT tokenVersion / API Key), Escopo, Zod v4, Anti-Prototype Pollution (<=64 KB)
    A->>P: Transação UNIQUE (project_id, scope, key) + cria Job (WAITING)
    alt Chave já processada (concorrência ou replay)
        P-->>A: Retorna resposta persistida (replayed=true)
        A-->>C: 200 OK (sem duplicar job)
    else Nova chave
        A->>R: Enfileira em pq_user_<projectId>_<queueSlug> (UUID completo)
        A-->>C: 201 Created (job + x-correlation-id)
        R->>W: Entrega job ao worker de usuário
        W->>P: Atualiza Job=ACTIVE (filtro projectId + deletedAt=null) e cria JobAttempt
        alt Execução bem-sucedida
            W->>P: Job=COMPLETED + durationMs + result
        else Falha com tentativas restantes
            W->>P: Job=WAITING_RETRY + registra erro em JobAttempt
            W->>R: Reagenda com backoff exponencial
        else Tentativas esgotadas (attempts >= maxAttempts)
            W->>P: Job=FAILED + cria registro imutável em DeadLetterJob (DLQ)
        end
    end
```

### 3.2 Entrega de Webhooks Assinados (HMAC-SHA256 + Undici Anti-SSRF)

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente / Sistema
    participant A as API Fastify v5
    participant P as PostgreSQL
    participant R as Redis 8 (BullMQ v6)
    participant W as Worker Interno (pq_sys_*)
    participant E as Endpoint Externo

    C->>A: POST /api/v1/projects/:id/webhooks/events
    A->>P: Cria WebhookEvent + WebhookDelivery (PENDING)
    A->>R: Enfileira em pq_sys_<projectId>_webhook-deliveries
    A-->>C: 202 Accepted
    R->>W: Consome tarefa no handler interno dedicado
    W->>P: Busca WebhookEndpoint ativo (escopo projectId) e secretEnc
    W->>W: Descriptografa segredo (AES-256-GCM com chave dedicada)
    W->>W: Gera HMAC-SHA256 sobre timestamp + payload bruto
    W->>E: Undici Agent (lookup anti-SSRF no socket sem TOCTOU) + redirect=manual + timeout
    E-->>W: HTTP Status + Body (leitura limitada a 64 KB)
    W->>P: Atualiza WebhookDelivery (SUCCESS, FAILED ou DEAD + latência)
```

---

## 4. Persistência Dual (PostgreSQL vs. Redis) e Modelo de Dados

| Aspecto | PostgreSQL 16 (Prisma ORM) | Redis 8 (BullMQ v6 + Auth State) |
| --- | --- | --- |
| **Papel principal** | Fonte durável de verdade (*System of Record*) com integridade referencial. | Broker de filas de baixa latência e estado efêmero com TTL. |
| **Dados armazenados** | Usuários (`token_version`), organizações, projetos, API Keys (hash SHA-256), filas, jobs, tentativas, DLQ, idempotência, webhooks, notificações e auditoria. | Filas `pq_user_*` e `pq_sys_*`, locks, delays, prioridades, retries, blacklist JWT, lockout de login, rate limit distribuído (`@fastify/rate-limit` + API Keys) e tokens de reset (`GETDEL`). |
| **Durabilidade** | Transações ACID, chaves estrangeiras com cascata e índices compostos. | `maxmemory-policy noeviction` impedindo despejo silencioso de jobs sob pressão de memória. |

### Modelo de Dados (`15` Entidades · `6` Enums · `2` Migrations)
- **Identidade e Multi-Tenancy:** `User` (inclui `token_version` da migration `0002_security_hardening`), `Organization`, `OrganizationMember`, `Project` (raiz de isolamento tenant) e `ApiKey`.
- **Motor de Filas e Execução:** `Queue`, `Job`, `JobAttempt`, `DeadLetterJob` e `IdempotencyKey`.
- **Webhooks, Notificações e Auditoria:** `WebhookEndpoint`, `WebhookEvent`, `WebhookDelivery`, `NotificationEvent` e `AuditLog`.
- **Enums (`6`):** `OrgRole` (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`), `QueueStatus` (`ACTIVE`, `PAUSED`), `JobStatus` (`WAITING`, `ACTIVE`, `COMPLETED`, `FAILED`, `DELAYED`, `WAITING_RETRY`, **`CANCELLED`**), `DeliveryStatus` (`PENDING`, `SUCCESS`, `FAILED`, `DEAD`), `NotificationChannel` (`EMAIL`, `WEBHOOK`, `WHATSAPP`, `HTTP`) e `NotificationStatus` (`QUEUED`, `SENT`, `FAILED`).

---

## 5. Motor de Filas, DLQ e Segurança em Profundidade (`v1.1.0`)

- **Isolamento estrito Multi-Tenant no Worker (`PQ-AUD-01`, `PQ-AUD-03`):**
  - Filas de usuário utilizam `pq_user_<projectId>_<slug>` (UUID completo do projeto) e jamais executam handlers de sistema.
  - Filas internas (`webhook-deliveries`, `email-notifications`, `whatsapp-messages`, `notification-http`) rodam no namespace `pq_sys_<projectId>_<slug>` com handlers dedicados.
  - Todas as queries/updates do Worker filtram obrigatoriamente por `projectId` e `deletedAt: null`; workers órfãos são encerrados automaticamente e quotas limitam filas/webhooks por projeto.
- **Anti-SSRF sem TOCTOU (`PQ-AUD-02`):** `packages/shared/src/ssrf.ts` implementa um `Agent` Undici com `lookup` customizado que valida todos os endereços IPv4/IPv6 resolvidos no exato instante da conexão (bloqueando loopback, redes privadas, link-local/metadata `169.254.169.254` e IPv6 interno), aliado a `redirect: "manual"` e leitura limitada a 64 KB.
- **Autenticação, JWT e Criptografia (`PQ-AUD-05`, `PQ-AUD-07`):** `scrypt` + salt aleatório, timing oracle mitigado no login, `User.token_version` invalidando sessões antigas após reset de senha, operações atômicas `GETDEL`/Lua no Redis, chave AES-256-GCM de webhooks separada de `JWT_SECRET`, seed de conta `OWNER` opt-in e zero credenciais hardcoded no bundle SPA de produção.
- **Proxy, Rate Limit, SSE e Concorrência (`PQ-AUD-04`, `PQ-AUD-06`, `PQ-AUD-08`, `PQ-AUD-09`):** `TRUST_PROXY` configurável (`"false"` local / `"loopback, linklocal, uniquelocal"` em produção — mitigando `GHSA-444r-cwp2-x5xf`), `@fastify/rate-limit` distribuído em Redis (`skipOnError: true`), revalidação periódica e limite de conexões no stream SSE, reivindicação atômica na DLQ com rollback lógico (`503`), cancelamento real no BullMQ (`JobStatus.CANCELLED`), `/docs` bloqueado em produção e validação UUID/Zod em todas as rotas.

---

## 6. Registro de Decisões e Evolução Arquitetural (`v1.0.0 → v1.1.0`)

Seguindo a padronização adotada no projeto (**QUANDO / POR QUÊ / O QUÊ E COMO / VERIFICAÇÃO**):

### Ciclo `v1.1.0` — Hardening Completo, Upgrade Major e Alinhamento Dashboard × API
- **QUANDO:** `2026-12-16` · Commits `496181a`, `bff07e1`, `92cadbd` e `fd1d0a6` · Tag anotada `v1.1.0` (sobre baseline `v1.0.0` / `588a6a7`).
- **POR QUÊ:** Auditoria white-box completa revelou `9` vulnerabilidades (`PQ-AUD-01` a `PQ-AUD-09`), `9` avisos em dependências de produção (`fastify@4`, `zod@3`, `bullmq@5`), `5` quebras de contrato entre `apps/dashboard` e `apps/api` (listagem de jobs `{ items }` vs `{ jobs }`, `stats` de filas, `retryPolicy`, exibição de `signingSecret` e fluxo `forgot-password`) e mockups ilustrativos no `README.md`.
- **O QUÊ E COMO:**
  - `PQ-AUD-01` a `PQ-AUD-03`: separação de namespaces `pq_user_*`/`pq_sys_*` com UUID completo, filtro obrigatório por `projectId`/`deletedAt: null` no Worker, Undici `Agent` anti-SSRF sem TOCTOU, encerramento de workers órfãos e quotas por projeto.
  - `PQ-AUD-04` a `PQ-AUD-09`: `TRUST_PROXY` seguro, rate limit em Redis, seed opt-in e remoção de credenciais do bundle SPA, limite/revalidação no SSE, migration `0002_security_hardening` (`User.token_version` e `JobStatus.CANCELLED`), chave de webhook separada, DLQ atômica, `/docs` desabilitado em produção, `REDISCLI_AUTH`, Dockerfiles com `npm ci --omit=dev` e `npm audit --omit=dev --audit-level=high` bloqueante no CI.
  - **Upgrade major:** Fastify `^5.12.10` (+ plugins `@fastify/*` compatíveis), Zod `^4.6.7` e BullMQ `^6.7.15`.
  - **Contratos & Produção:** alinhamento completo entre `apps/dashboard` e `apps/api`, novo deploy de produção na Vercel (`dpl_GwWM58y5JYaKnQcNpPG8VjEiJ9oX`) e substituição dos mockups por 7 capturas reais em `docs/screenshots/`.
- **VERIFICAÇÃO:**
  - `npm audit --omit=dev --audit-level=high`: **0 vulnerabilidades**.
  - `npm run build` (6/6 workspaces) e `npm run typecheck` (6/6 workspaces): **PASSOU**.
  - `npm test`: **58 testes passaram** (`36/36` de regressão de segurança em `tests/security/hardening.test.ts` + `22` testes unitários/API).
  - Validação ao vivo em [pulsequeue-sigma.vercel.app](https://pulsequeue-sigma.vercel.app): login sem pré-preenchimento, SSE conectado, `Filas` com contadores reais e `Jobs` listando todos os 5 jobs.

---

## 7. Testes, CI, Infraestrutura e Evolução para Alta Escala

- **Pipeline [`.github/workflows/security.yml`](../.github/workflows/security.yml):** `npm ci` → `db:generate` → `build` (6 workspaces) → `typecheck` (strict) → `npm test` (`58` testes) → `npm audit --omit=dev --audit-level=high` (bloqueante) → `Gitleaks` (`fetch-depth: 0`).
- **Topologias de Deploy:**
  - **Nuvem gerenciada (Vercel + Render):** Dashboard SPA na Vercel Edge com headers de segurança + Web Service Node.js na Render (`scripts/start-render.mjs` supervisionando API Fastify e Worker BullMQ) conectado à rede interna com PostgreSQL 16 e Key Value / Redis 8 (`noeviction`).
  - **Self-hosted (Docker Compose endurecido):** Nginx Unprivileged (`:8080` + CSP) fazendo proxy para containers non-root (`USER node`, `npm ci --omit=dev`) na rede interna `pulsequeue_internal`, com PostgreSQL 16 sem porta pública e Redis protegido por `--requirepass` / `REDISCLI_AUTH`.
- **Evolução para alta escala:**
  1. **Desacoplamento horizontal do Worker:** réplicas dedicadas com autoscaling pelo tamanho das filas no Redis.
  2. **Telemetria padronizada:** métricas Prometheus (`/metrics`) e traces OpenTelemetry (OTLP).
  3. **Row-Level Security (RLS) no PostgreSQL:** complementar o RBAC da API com políticas RLS nativas por `organization_id` e `project_id`.
  4. **Particionamento e retenção:** particionamento temporal em `jobs`, `job_attempts`, `webhook_deliveries` e `audit_logs` com arquivamento automático.
