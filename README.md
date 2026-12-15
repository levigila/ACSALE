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
3. Revise as informações; a importação e todas as alterações são salvas automaticamente no servidor.
4. Recarregue a página e confira os dados antes de remover qualquer cópia local. A versão original no navegador não é apagada pela importação.

A exportação contém os dados efetivamente persistidos na aplicação: lançamentos, metas, contas, cartões, categorias, planejamento do casal e confirmação do saldo da meta. Textos históricos fixos não são registros persistidos e não são migrados.

As movimentações são separadas por responsável: **Minhas**, **Acsa** e **Juntos**. O formulário permite alterar essa classificação, e os indicadores gerais consideram os três grupos. As abas são uma organização de dados; nesta versão ainda há um único acesso administrativo compartilhado.

Nas metas financeiras, o ACSALE calcula o aporte mensal necessário para alcançar o valor-alvo no prazo informado, compara com o aporte escolhido e permite aplicar a sugestão. O cálculo considera o saldo informado e não presume juros ou rendimentos.

Um banco já preenchido não aceita essa importação inicial. Para evitar perda de dados, a gravação no servidor usa um número de versão: se outra sessão tiver salvo antes, o servidor rejeita a gravação e a tela mantém a cópia não salva para exportação. No modo servidor, as alterações são enviadas automaticamente; em caso de falha, a tela informa o erro e oferece nova tentativa.

## Configuração no Render com Neon

O projeto Neon existente está vinculado localmente. O `render.yaml` declara somente o web service: não cria um segundo banco no Render. O Blueprint gera `SESSION_SECRET` e `ADMIN_PASSWORD`, define o usuário inicial como `admin` e o servidor deriva a origem HTTPS de `RENDER_EXTERNAL_HOSTNAME`. O endereço de banco não é copiado para o repositório: o Neon fornece as credenciais e o Render precisa recebê-las como variável secreta.

1. No Neon Console, abra o projeto vinculado, escolha a branch e use **Connect** para obter a connection string PostgreSQL **pooled**. Não compartilhe essa URL: ela contém credenciais.
2. No Render, crie/sincronize o Blueprint usando este repositório e a branch `main`. No serviço web, configure `DATABASE_URL` com a connection string do Neon pelo painel de variáveis do Render. O Blueprint usa `sync: false` para não salvar esse segredo no repositório.
3. Confirme os planos, região, limites e backups do Render e do Neon antes de aprovar. A configuração ainda pode gerar custos para o web service no Render; verifique os serviços existentes para evitar duplicidades.
4. Após o deploy, consulte `ADMIN_PASSWORD` nas variáveis do serviço Render, revele/copiei o valor no próprio painel e salve-o em um gerenciador de senhas. O usuário inicial é `admin`. Não cole a senha em logs, commits ou no chat. Se a senha não estiver disponível para leitura, defina diretamente no painel uma senha aleatória de pelo menos 16 caracteres e até 72 bytes UTF-8; salve e redeploy.
5. Se o serviço já foi criado manualmente e não é gerenciado por um Blueprint, o `render.yaml` sozinho não altera esse serviço. Configure no painel `DATABASE_URL` com a URL pooled do Neon, `ADMIN_USERNAME=admin` e `ADMIN_PASSWORD` (senha forte e aleatória). `SESSION_SECRET` deve ter pelo menos 32 caracteres aleatórios. `PUBLIC_ORIGIN` pode ficar vazio no Render: o servidor usa o hostname fornecido por Render. Não é necessário configurar `ADMIN_PASSWORD_HASH`.
6. O comando de build é `npm ci --include=dev && npm run build:server`, e o comando de início é `npm start`. Valide autenticação, conexão TLS, backups, importação, restauração e acesso indevido antes de inserir dados reais.
7. Para habilitar insights com IA, adicione `MORPH_API_KEY` como segredo nas variáveis do serviço Render e redeploy. A chave não deve ser colocada no repositório, no frontend ou no chat. Sem essa variável, os demais recursos continuam disponíveis e a API de insights responde que está desabilitada.

Para instalações fora do Render que não possam guardar `ADMIN_PASSWORD`, gere um hash no terminal local com `npm run password-hash` e configure `ADMIN_PASSWORD_HASH` no gerenciador de segredos. Não configure simultaneamente `ADMIN_PASSWORD` e `ADMIN_PASSWORD_HASH`.

**Conexão com o banco:** o blueprint usa a rede privada interna do Render; ele não configura TLS PostgreSQL adicional. A documentação do Render informa que a conexão interna pode usar certificados autoassinados. Avalie e configure transporte autenticado apropriado ao ambiente antes de guardar dados reais; não desative verificação de certificados como solução genérica.

## Características e limites do servidor

- Um único usuário administrador configurado por ambiente; sem cadastro público, compartilhamento entre usuários ou autenticação multifator.
- A senha pode ser trocada na sessão autenticada por uma senha normal escolhida pelo usuário (16 a 72 bytes); o servidor gera e persiste o hash automaticamente na tabela `admin_credential` do Neon, e essa senha continua válida após novos deploys. Não há recuperação autônoma para quem esqueceu a senha atual. Para voltar à senha configurada em `ADMIN_PASSWORD`/`ADMIN_PASSWORD_HASH`, um operador com acesso administrativo ao banco pode remover somente a credencial substituta com `DELETE FROM admin_credential WHERE id = 1;`; depois, a senha configurada no ambiente volta a valer. Guarde a nova senha em um gerenciador de senhas.
- A tela de metas oferece sugestões determinísticas de aporte mensal e estimativa de prazo, sem presumir rendimentos. O botão de insights opcionais envia à Morph somente totais mensais e números das metas, sem descrições de lançamentos, nomes das contas ou nomes das metas; exige sessão autenticada, tem limite de uso e não altera dados. A resposta é informativa e pode conter erros. Configure `MORPH_API_KEY` como segredo no ambiente do servidor para habilitar a integração.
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
