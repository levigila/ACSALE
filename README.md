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

A exportação contém os dados efetivamente persistidos na aplicação: lançamentos, transferências, planos de parcelas, metas, contas, cartões, categorias, despesas recorrentes, parâmetros da reserva, planejamento do casal e confirmação do saldo da meta. Textos históricos fixos não são registros persistidos e não são migrados.

As movimentações são separadas por responsável: **Minhas**, **Acsa** e **Juntos**. O formulário permite alterar essa classificação, e os indicadores gerais consideram os três grupos. As abas são uma organização de dados; nesta versão ainda há um único acesso administrativo compartilhado.

Nas metas financeiras, o ACSALE calcula o aporte mensal necessário para alcançar o valor-alvo no prazo informado, compara com o aporte escolhido e permite aplicar a sugestão. O cálculo considera o saldo informado e não presume juros ou rendimentos.

O planejamento do casal permanece uma simulação global, comum às abas. A distribuição inteligente apresenta uma prévia em centavos, com percentuais configuráveis sobre o saldo após despesas essenciais; 50/30/20 e 60/20/20 são indicadores de referência, não metas obrigatórias. As despesas recorrentes de Juntos podem ser copiadas explicitamente para a prévia, sem somá-las automaticamente aos lançamentos. A confirmação de **Aplicar distribuição recomendada** substitui os valores agregados do planejamento, sem criar movimentações. Alterações posteriores não atualizam silenciosamente os valores aprovados. Se o saldo individual tiver um centavo indivisível, ele é atribuído ao participante 1. O período selecionado filtra apenas as referências, não cria planejamentos mensais.

Um banco já preenchido não aceita essa importação inicial. Para evitar perda de dados, a gravação no servidor usa um número de versão: se outra sessão tiver salvo antes, o servidor rejeita a gravação e a tela mantém a cópia não salva para exportação. No modo servidor, as alterações são enviadas automaticamente; em caso de falha, a tela informa o erro e oferece nova tentativa.

## Configuração no Render com Neon

O projeto Neon existente está vinculado localmente. O `render.yaml` declara somente o web service: não cria um segundo banco no Render. O Blueprint gera `SESSION_SECRET` e `ADMIN_PASSWORD`, define o usuário inicial como `admin` e o servidor deriva a origem HTTPS de `RENDER_EXTERNAL_HOSTNAME`. O endereço de banco não é copiado para o repositório: o Neon fornece as credenciais e o Render precisa recebê-las como variável secreta.

1. No Neon Console, abra o projeto vinculado, escolha a branch e use **Connect** para obter a connection string PostgreSQL **pooled**. Não compartilhe essa URL: ela contém credenciais.
2. No Render, crie/sincronize o Blueprint usando este repositório e a branch `main`. No serviço web, configure `DATABASE_URL` com a connection string do Neon pelo painel de variáveis do Render. O Blueprint usa `sync: false` para não salvar esse segredo no repositório.
3. Confirme os planos, região, limites e backups do Render e do Neon antes de aprovar. A configuração ainda pode gerar custos para o web service no Render; verifique os serviços existentes para evitar duplicidades.
4. Após o deploy, consulte `ADMIN_PASSWORD` nas variáveis do serviço Render, revele/copiei o valor no próprio painel e salve-o em um gerenciador de senhas. O usuário inicial é `admin`. Não cole a senha em logs, commits ou no chat. Se a senha não estiver disponível para leitura, defina diretamente no painel uma senha aleatória de pelo menos 16 caracteres e até 72 bytes UTF-8; salve e redeploy.
5. Se o serviço já foi criado manualmente e não é gerenciado por um Blueprint, o `render.yaml` sozinho não altera esse serviço. Configure no painel `DATABASE_URL` com a URL pooled do Neon, `ADMIN_USERNAME=admin` e `ADMIN_PASSWORD` (senha forte e aleatória). `SESSION_SECRET` deve ter pelo menos 32 caracteres aleatórios. `PUBLIC_ORIGIN` pode ficar vazio no Render: o servidor usa o hostname fornecido por Render. Não é necessário configurar `ADMIN_PASSWORD_HASH`.
6. O comando de build é `npm ci --include=dev && npm run build:server`, e o comando de início é `npm start`. Valide autenticação, conexão TLS, backups, importação, restauração e acesso indevido antes de inserir dados reais.
7. Para habilitar insights e o assistente financeiro, adicione `MORPH_API_KEY` como segredo nas variáveis do serviço Render e redeploy. Ambos usam o modelo Morph `morph-dsv41flash-1214`, com raciocínio desativado; o assistente envia imagens no formato multimodal da API. A chave não deve ser colocada no repositório, no frontend ou no chat. Sem essa variável, os demais recursos continuam disponíveis e os recursos de IA informam que estão desabilitados.
8. Para alertas, configure `ALERTS_JOB_SECRET` no Render e use o mesmo valor como **Actions secret** no GitHub. Para push, configure `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` no Render. Gere um par localmente com `npx web-push generate-vapid-keys`; não publique a chave privada nem a envie pelo chat. Use um subject como `mailto:seu-email@exemplo.com`. Depois, redeploy o serviço.

Para instalações fora do Render que não possam guardar `ADMIN_PASSWORD`, gere um hash no terminal local com `npm run password-hash` e configure `ADMIN_PASSWORD_HASH` no gerenciador de segredos. Não configure simultaneamente `ADMIN_PASSWORD` e `ADMIN_PASSWORD_HASH`.

**Conexão com o banco:** o blueprint usa a rede privada interna do Render; ele não configura TLS PostgreSQL adicional. A documentação do Render informa que a conexão interna pode usar certificados autoassinados. Avalie e configure transporte autenticado apropriado ao ambiente antes de guardar dados reais; não desative verificação de certificados como solução genérica.

## Características e limites do servidor

- Um único usuário administrador configurado por ambiente; sem cadastro público, compartilhamento entre usuários ou autenticação multifator.
- A senha pode ser trocada na sessão autenticada por uma senha normal escolhida pelo usuário (16 a 72 bytes); o servidor gera e persiste o hash automaticamente na tabela `admin_credential` do Neon, e essa senha continua válida após novos deploys. Não há recuperação autônoma para quem esqueceu a senha atual. Para voltar à senha configurada em `ADMIN_PASSWORD`/`ADMIN_PASSWORD_HASH`, um operador com acesso administrativo ao banco pode remover somente a credencial substituta com `DELETE FROM admin_credential WHERE id = 1;`; depois, a senha configurada no ambiente volta a valer. Guarde a nova senha em um gerenciador de senhas.
- A tela de metas oferece sugestões determinísticas de aporte mensal e estimativa de prazo, sem presumir rendimentos. Os insights enviam à Morph somente totais mensais e números das metas, sem descrições de lançamentos, nomes das contas ou nomes das metas.
- O **Assistente financeiro** tem histórico persistente por usuário autenticado, responde consultas com o contexto financeiro calculado no servidor e pode propor entradas, saídas, transferências, alterações de metas e limites, edição de movimentações, planos de parcelas e exclusões. Cada ação aparece como proposta individual; nenhuma escrita ocorre antes de **Confirmar**. O assistente recebe o estado atual dos cartões recentes; uma confirmação anterior não garante que o registro não tenha sido alterado depois. Para registrar intencionalmente outro lançamento idêntico a uma proposta recente, informe que deseja um novo lançamento. Para editar ou excluir, informe a descrição ou o nome exato e confira os efeitos calculados pelo servidor. Se os dados mudarem, cancele e solicite nova proposta. Alterar uma parcela atualiza o total do plano; alterar sua conta ou categoria também altera as demais parcelas. Ao alterar o valor de uma entrada destinada a metas, informe a nova divisão completa. Exclusões podem abranger movimentações, contas, cartões, metas, transferências, despesas recorrentes, categorias e planos de parcelas: a prévia mostra desvinculações e remoções relacionadas. Categorias são globais; a categoria removida é substituída por Outros. A meta obrigatória não pode ser excluída. Ao remover conta ou cartão ligado a planos, os lançamentos são preservados em uma conta “A confirmar”, criada se necessário. Vínculos ambíguos ou de outra aba impedem a exclusão. Ações confirmadas recebem auditoria e podem ser desfeitas se os dados envolvidos não tiverem mudado depois. Transferências não são contabilizadas como receitas ou despesas. O modelo não tem acesso SQL direto.
- Ao pedir uma categoria, o assistente apresenta as opções cadastradas. Apelidos e termos comuns, como “99” para uma única conta 99Pay e “alimentos” para Alimentação, podem ser reconhecidos; em caso de ambiguidade, informe o nome completo. Para listas extensas, as opções restantes ficam na tela Categorias. Revise a conta e a categoria no cartão antes de confirmar.
- O assistente usa a aba selecionada. Se você especificar “aba Juntos”, “aba Minhas” ou “aba Acsa” na mensagem, essa aba será usada na solicitação e selecionada na interface. Todos com o acesso compartilhado podem solicitar alterações em Juntos; cada proposta exige confirmação. Não há permissões individuais por participante.
- Uma proposta de movimentação pode ter vencimento em branco e uma data de pagamento ou recebimento separada. Quando informada, essa data é usada para os saldos e totais mensais.
- O chat e o contexto financeiro necessário são enviados ao serviço externo Morph para gerar respostas. A tela informa essa transmissão. A entrada por voz usa a API de reconhecimento disponível no navegador; disponibilidade e processamento do áudio dependem do navegador. Anexos `.txt`, `.csv` e `.json` e PDFs (até 3 MB, 8 páginas e 8.000 caracteres extraídos) são lidos no navegador. PDFs digitalizados são convertidos em imagens. Imagens PNG/JPEG/WebP (até 3 MB) são enviadas à Morph; todos os anexos só são transmitidos quando você envia a mensagem.
- As ações pelo chat continuam limitadas a dados e entidades que já existem e passam pelas validações do servidor. O modelo não paga contas, não acessa bancos e não executa transferências reais. Pagamento de fatura não é registrado como nova despesa.
- Despesas recorrentes podem ser cadastradas com valor e vencimento em branco, classificação como essenciais, conta, prazo final, débito automático e preferências de lembrete. A reserva acompanha uma conta existente que você associa explicitamente; o saldo informado de R$ 280,81 em 15/12/2026 só é sugerido quando você marca essa conta como reserva. O alvo inicial de R$ 1.372 é editável; alertas críticos usam o limite de R$ 1.000. A meta de três meses de despesas essenciais só é calculada quando os valores das despesas essenciais ativas estiverem preenchidos e, por enquanto, é informativa.
- O workflow [alertas-diarios.yml](./.github/workflows/alertas-diarios.yml) roda às 10h30 UTC (7h30 em `America/Recife`) e também pode ser iniciado manualmente pelo `workflow_dispatch`. Ele chama `POST /jobs/alertas-diarios` com `Authorization: Bearer <ALERTS_JOB_SECRET>`. O endpoint rejeita segredo ausente/incorreto e registra cada data uma única vez no PostgreSQL. Os alertas aparecem no sino da aplicação; push é opcional e exige as chaves VAPID e permissão do navegador. O push não inclui valores na tela bloqueada.
- Os alertas incluem resumo agrupado de compromissos dentro dos próximos sete dias, lembretes individuais configurados para 3, 1 e 0 dias, avisos diários de vencidos, possível insuficiência antes de débito automático quando o saldo é conhecido, saldo da reserva e risco das metas. Despesas recorrentes só geram avisos previstos quando valor e vencimento foram informados. O sistema não acessa bancos, não paga contas e não movimenta dinheiro.
- Sessões em PostgreSQL, cookie `HttpOnly`, `SameSite=Strict`, `Secure` em produção, validação de origem nas alterações e limite básico de tentativas de login por processo.
- Banco com um documento JSONB versionado, validado na API; não é uma modelagem relacional completa de transações. O limite de requisição JSON é 5 MB. O backend ainda não centraliza todos os cálculos financeiros.
- A aplicação e o banco não fornecem, por si só, criptografia de aplicação, controle granular por participante, trilha de auditoria completa ou recuperação automática de backups. A proteção dos dados armazenados depende também do provedor e das configurações da conta.
- A trilha de auditoria cobre as escritas feitas pelo assistente, não todas as alterações feitas pelas demais telas. Leitura de anexos usa extração de texto local ou análise visual pela Morph; confirme cada lançamento proposto, pois OCR e interpretação podem falhar. O ciclo completo de faturas, investimentos e permissões reais para múltiplos participantes ainda não estão implementados.

### Alertas diários e notificações push

1. No Render, configure um segredo aleatório forte como `ALERTS_JOB_SECRET`. Não use o valor padrão nem o coloque no YAML.
2. No GitHub, abra **Settings → Secrets and variables → Actions → New repository secret** e crie `ALERTS_JOB_SECRET` com exatamente o mesmo valor.
3. Configure `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` e `VAPID_SUBJECT` no Render para habilitar push; redeploy após configurar. Sem essas variáveis, os alertas continuam disponíveis dentro do ACSALE e a API informa que push está indisponível.
4. No ACSALE, edite uma conta existente para associá-la à reserva. Edite as despesas recorrentes para preencher somente valores, contas, vencimentos e datas finais confirmados; marque essenciais e débito automático de acordo com sua situação.
5. Para testar, acione **Actions → Alertas financeiros diários → Run workflow** no GitHub. Depois, atualize o sino no ACSALE. Para push, clique **Ativar** no centro de notificações e permita a notificação no navegador. Nenhuma operação financeira é executada.
6. O agendamento está em UTC: `30 10 * * *` equivale a 7h30 em `America/Recife`. Para alterar o horário, atualize o cron no workflow; o botão manual permanece disponível.

## Validação

```powershell
npm test
npm run build
npm run build:server
npm audit
```

Os testes de armazenamento usam um emulador PostgreSQL em memória; não substituem testes com uma instância PostgreSQL real nem uma validação do deploy no Render.
