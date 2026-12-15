# Política de Segurança — PulseQueue

## Versões suportadas

A branch principal (`main`) recebe correções de segurança e atualizações de dependências continuamente.

## Como reportar uma vulnerabilidade

Se você identificar uma vulnerabilidade de segurança no **PulseQueue**, não abra uma issue pública com detalhes exploráveis.

1. Envie um relato privado descrevendo:
   - Componente ou endpoint afetado.
   - Passos claros de reprodução em ambiente local.
   - Impacto estimado e possível mitigação.
2. Evite realizar testes contra instâncias de terceiros ou cargas destrutivas.
3. A equipe confirmará o recebimento em até 48 horas úteis e coordenará a correção e a divulgação responsável.

## Práticas de segurança adotadas

- Senhas armazenadas com `scrypt` + salt único e comparação em tempo constante.
- API Keys persistidas exclusivamente em hash SHA-256 com exibição única.
- Webhooks assinados com HMAC-SHA256, janela anti-replay e proteção anti-SSRF com validação DNS.
- Containers Docker executados com usuários não privilegiados e rede interna isolada para PostgreSQL e Redis.
