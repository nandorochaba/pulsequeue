# Motor de Filas, Retry Exponencial, DLQ e Idempotência

## Ciclo de vida de um job

Estados suportados:
- `WAITING`: aguardando consumidor disponível.
- `DELAYED`: agendado para execução futura (`delayMs`).
- `ACTIVE`: em execução por um worker.
- `WAITING_RETRY`: falhou em uma tentativa e aguarda novo processamento com backoff.
- `COMPLETED`: finalizado com sucesso e resultado persistido.
- `FAILED`: tentativas esgotadas e encaminhado para a Dead Letter Queue.

## Backoff exponencial

Cada fila define sua própria política:
- `concurrency`: número máximo de jobs simultâneos por worker.
- `maxAttempts`: limite total de tentativas.
- `initialDelayMs`: atraso da primeira repetição.
- `backoffMult`: fator multiplicador por tentativa.
- `maxDelayMs`: teto máximo entre tentativas.

Fórmula aplicada: `min(initialDelayMs * (backoffMult ^ (tentativa - 1)), maxDelayMs)`.

## Dead Letter Queue (DLQ)

Quando `tentativa >= maxAttempts`, o worker grava atomicamente no PostgreSQL o status `FAILED` do job, o registro da última tentativa e uma entrada em `dead_letter_jobs` preservando payload original, histórico de erros e motivo da falha. O operador pode reprocessar itens individualmente ou em lote pela API ou Dashboard.

## Idempotência de requisições

A criação de jobs aceita `idempotencyKey` (no corpo ou cabeçalho `Idempotency-Key`). O registro é protegido contra corrida de concorrência pela restrição única `UNIQUE (project_id, scope, key)` no PostgreSQL. Requisições duplicadas dentro do TTL retornam a resposta original sem enfileirar novamente. A execução no worker assume semântica *at-least-once*, recomendando operações idempotentes nos consumidores.
