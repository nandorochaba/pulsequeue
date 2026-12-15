# Arquitetura do PulseQueue

O **PulseQueue** é estruturado como um monorepo modular com separação clara entre controle HTTP, processamento assíncrono, interface administrativa, persistência relacional e contratos compartilhados.

## Estrutura de serviços

| Serviço / Pacote | Responsabilidade |
| --- | --- |
| `apps/api` | API REST Fastify, autenticação JWT e API Keys, controle de acesso por organização/projeto, enfileiramento BullMQ, stream SSE e documentação OpenAPI. |
| `apps/worker` | Consumidor BullMQ conectado ao Redis; executa tarefas das filas, aplica backoff exponencial, registra tentativas, encaminha falhas definitivas para a DLQ e entrega webhooks/notificações. |
| `apps/dashboard` | Interface administrativa React + Tailwind + TanStack Query + Recharts com 10 módulos operacionais e atualização em tempo real via SSE. |
| `packages/database` | Schema Prisma ORM (15 entidades), migrations SQL versionadas e seed de demonstração. |
| `packages/shared` | Schemas Zod, criptografia (`scrypt`, JWT HS256, AES-256-GCM, HMAC-SHA256), backoff exponencial, cálculo de percentis e logger JSON estruturado. |
| `packages/config` | Validação centralizada de variáveis de ambiente com Zod. |

## Estratégia de dados: Redis vs. PostgreSQL

- **Redis + BullMQ**: armazena o estado operacional de alta frequência das filas (locks, agendamento de delays, prioridades, retries ativos e concorrência entre workers).
- **PostgreSQL + Prisma**: atua como fonte durável de verdade para usuários, organizações, projetos, chaves de API, histórico de jobs, tentativas (`job_attempts`), Dead Letter Queue (`dead_letter_jobs`), chaves de idempotência (`idempotency_keys`), entregas de webhooks e logs de auditoria (`audit_logs`).

## Rastreamento distribuído

Toda requisição HTTP recebe ou propaga o cabeçalho `x-correlation-id`. Esse identificador é persistido nos jobs, eventos de webhook, notificações, logs de auditoria e cabeçalhos HTTP entregues aos endpoints externos (`X-Correlation-Id`), permitindo rastrear um evento de ponta a ponta entre API, Redis, Worker e consumidor final.
