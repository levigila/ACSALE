# ACSALE

Aplicação de finanças pessoais, com modo local e uma preparação de servidor para um único titular. **O projeto ainda não foi publicado nem recebeu uma avaliação independente de segurança.** Não utilize a versão de servidor com dados financeiros reais até verificar a configuração, os backups e a segurança no ambiente escolhido.

## Modo local

Requer Node.js 22.12+ ou 24+. O deploy sugerido fixa Node.js 24.

```powershell
npm install
npm run dev
```

O modo local continua lendo os dados existentes no `localStorage` da mesma origem do navegador. Dados de uma origem não são compartilhados automaticamente com outra: por exemplo, `127.0.0.1:5173` e um domínio público têm armazenamentos distintos.

## Exportação e migração

Nenhum dado é enviado automaticamente. Para migrar futuramente:

1. Abra a versão local **no mesmo navegador, endereço e porta** onde os dados foram registrados. Clique em **Exportar cópia** e guarde o JSON em local privado. O arquivo não é criptografado; não envie seu conteúdo pelo chat nem o inclua no repositório.
2. No servidor configurado e verificado, entre com sua conta. Enquanto o banco estiver vazio, clique em **Importar cópia** e selecione o JSON local.
3. Revise as informações e clique em **Salvar no servidor**. Sem essa ação, a importação permanece apenas na tela.
4. Recarregue a página e confira os dados antes de remover qualquer cópia local. A versão original no navegador não é apagada pela importação.

A exportação contém os dados efetivamente persistidos na aplicação anterior: lançamentos, metas, contas, cartões, categorias e confirmação do saldo da meta. O antigo painel também exibia textos fixos de conciliação, marcos e saldos históricos diretamente no código; **esses textos não eram registros persistidos, não fazem parte do JSON e não são migrados**. Foram removidos da interface distribuída para não expor informações financeiras pessoais no código público. Consulte os documentos originais para esses dados e reconcilie-os manualmente antes de utilizá-los. A lógica de divergência de totais específicos daquele texto também foi removida; a conciliação atual verifica pendências e possíveis duplicidades.

Um banco já preenchido não aceita essa importação inicial. Para evitar perda de dados, a gravação no servidor usa um número de versão: se outra sessão tiver salvo antes, o servidor rejeita a gravação e a tela mantém a cópia não salva para exportação. No modo servidor, alterações exigem **Salvar no servidor**; fechar a página sem salvar pode perdê-las.

## Configuração futura no Render

O arquivo `render.yaml` é um ponto de partida para um serviço Node e um PostgreSQL privado, pagos. Planos, disponibilidade e custos devem ser conferidos no painel do provedor. Não há infraestrutura criada por este projeto automaticamente.

1. Faça uma revisão do código e confirme o plano, a região, backups e custo antes de criar recursos. O repositório e os arquivos distribuídos não devem conter dados financeiros reais, cópias JSON, senhas ou segredos.
2. Gere localmente um hash bcrypt com `npm run password-hash`. A senha é digitada no terminal sem ser exibida; use pelo menos 16 caracteres e até 72 bytes UTF-8. O hash e a senha devem permanecer privados.
3. Configure pessoalmente no painel do Render `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH` e `PUBLIC_ORIGIN`. A origem deve ser exata, HTTPS, sem barra final, por exemplo `https://seu-dominio.example`. Não envie credenciais ou valores de variáveis pelo chat.
4. O blueprint associa `DATABASE_URL` ao PostgreSQL interno e gera `SESSION_SECRET`. O serviço compila com `npm ci --include=dev && npm run build:server` e inicia com `npm start`. O servidor recusa iniciar com um frontend compilado no modo local.
5. Valide autenticação, TLS, backups, importação, restauração e acesso indevido antes de inserir dados reais. Faça uma avaliação de segurança independente e configure monitoramento.

**Conexão com o banco:** o blueprint usa a rede privada interna do Render; ele não configura TLS PostgreSQL adicional. A documentação do Render informa que a conexão interna pode usar certificados autoassinados. Avalie e configure transporte autenticado apropriado ao ambiente antes de guardar dados reais; não desative verificação de certificados como solução genérica.

## Características e limites do servidor

- Um único usuário administrador configurado por ambiente; sem cadastro público, compartilhamento entre usuários, recuperação de senha ou autenticação multifator.
- Sessões em PostgreSQL, cookie `HttpOnly`, `SameSite=Strict`, `Secure` em produção, validação de origem nas alterações e limite básico de tentativas de login por processo.
- Banco com um documento JSONB versionado, validado na API; não é uma modelagem relacional completa de transações. O limite de requisição é 2 MB. O backend ainda não centraliza todos os cálculos financeiros.
- A aplicação e o banco não fornecem, por si só, criptografia de aplicação, controle granular por participante, trilha de auditoria completa ou recuperação automática de backups. A proteção dos dados armazenados depende também do provedor e das configurações da conta.
- Recorrências, parcelas, ciclo completo de faturas, investimentos, relatórios completos e permissões reais para múltiplos participantes permanecem fora desta versão.

## Validação

```powershell
npm test
npm run build
npm run build:server
npm audit
```

Os testes de armazenamento usam um emulador PostgreSQL em memória; não substituem testes com uma instância PostgreSQL real nem uma validação do deploy no Render.
