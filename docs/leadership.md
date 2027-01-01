# Última etapa: liderança no Hermes

**Candidata local 0.3.0-rc.5:** veja [troca pelo navegador e limites](operator-switch.md). O fluxo `switch:` é independente da antiga extensão e do vínculo abaixo. Não instalar em produção.

**Na prévia 0.2.1, use somente um perfil já vinculado.** Criação e transferência descritas abaixo exigem recursos de laboratório ausentes no pacote. Se precisar delas, pare antes de ativar.

O passo não transfere cargos ao instalar, abrir a tela, conectar ou criar perfil. Escolha um tenant e salve a rota desligada. Clique em **Identificar liderança atual**. O worker pagina os agentes da empresa, ignora encerrados/rejeitados e exige um único `role: ceo` operacional. Não escolhe pelo nome nem divulga a equipe. Informe o nome exato de um perfil autorizado ou crie um isolado. Configure modelo e gateway antes do teste. Para um CEO externo existente, valide o vínculo atual, sem copiar instruções nem alterar cargos.

Para migrar, revise AGENTS.md, origem e destino, confira o teste e marque a confirmação. A prévia vence em cinco minutos, é pessoal, não sobrevive a reinício e precisa ser refeita se o plano, o perfil ou o conteúdo mudar. O conteúdo local de SOUL.md não vai para a UI. `mergeSoul` preserva a política local e só atualiza o bloco do mesmo proprietário com checksum intacto. Marcador estranho ou editado bloqueia a operação. A ativação dos cartões é separada.

A identificação não lista perfis. Escolha **Usar perfil existente** ou **Criar novo perfil**. Só a primeira ação pode consultar opções autorizadas (`profiles(scope)`); sem catálogo, informe o nome exato. A segunda exige nova confirmação para criar. Cancelar descarta a escolha e a prévia, não apaga um perfil já criado. Se a criação demorar ou falhar, confira o resultado no Hermes e retome como existente. A tentativa fica registrada por empresa, painel e nome para não duplicar a escrita. O painel temporário do grupo não autoriza criação nem comprova a identidade do perfil.

## Migração experimental — fora do pacote

Com os pré-requisitos de teste abaixo, execute `node integration/paperclip.mjs --migration` separadamente do ensaio normal. Só essa instalação descartável injeta `integration/lab-client.js` e a autoridade de `integration/migration.mjs`. O teste usa sessão autenticada, servidor Paperclip e PostgreSQL privados e gateway Hermes real. A extensão acrescenta uma tabela de revisões e uma operação de troca no banco de teste; **não é uma API nativa**. Não aponte para instalações existentes. O administrador sintético aprova a própria revisão por uma chamada explícita do ensaio, não por tela administrativa ou dupla aprovação.

`review` registra o pedido; `authorizeTransition` deve provar aprovação vigente do ator, empresa, grupo, agente, perfil, rota, versões e conteúdo exatos. O laboratório revalida permissões e revisão sob bloqueio, troca o adaptador do mesmo agente e preserva o arquivo de origem. Compara a cópia anterior de SOUL.md, instala sem sobrescrever outro arquivo e testa reversão após falha induzida. Não há transação distribuída: perda de confirmação do commit ou edição conflitante exige reconciliação. Nem `linkApproval` nem login CLI substituem essa autorização. A criação isolada e a troca são provas distintas: o perfil novo é cancelado e a troca usa o perfil sintético com gateway configurado. O bridge pode expirar em 30 segundos antes do retorno do Hermes; não repita a criação nesse ambiente.

## Montagem já integrada (referência para manutenção)

Em `src/worker.js`, importar `registerLeadership` de `./leadership.js`. Em `setup(ctx)`, uma vez, antes de registrar o job:

```js
const leadershipReady = registerLeadership(ctx, deps?.leadership)
```

Como primeira instrução dentro do `try` de cada empresa em `sync`, antes de resolver segredo, consultar cartões, criar quadro ou simular:

```js
if (!(await leadershipReady({ companyId, tenant, config }))) {
  ctx.logger.warn('Clipspan: liderança não verificada', { companyId })
  continue
}
```

Aplicar a mesma guarda em qualquer outro caminho de sincronização. Não usar flags do navegador ou da configuração para substituir o recibo em `ctx.state`, empresa / `leadership` / `verified-v1`. A guarda confere configuração, empresa, tenant, origem do painel, referência do segredo, CEO único, perfil, endereço do gateway e teste ao vivo em cada execução. Se o usuário editar `enabled` diretamente, isso não libera o job. Atualizar os testes do job com estado e prova válidos, sem bypass. O manifesto já contém as capacidades de leitura de agentes e estado necessárias.

Em `src/ui.jsx`, importar `{ LeadershipStep }` de `./leadership-step.jsx`. No componente da organização, definir `const [verifiedRoute, setVerifiedRoute] = React.useState(null)` e `const route = JSON.stringify([id, baseUrl, secret, tenant])` após obter esses valores. Salvar `companies: [{companyId:id,tenant,mode:'off'}]` com `enabled:false` em um botão de preparar rota após escolher o tenant; não sobrescrever outras empresas. No marcador `LEADERSHIP_ONBOARDING`:

```jsx
<LeadershipStep key={route} companyId={id} plugin={plugin} api={api}
  disabled={!connected || !tenant || !saved.companies?.some(c => c.companyId === id && c.tenant === tenant)}
  onVerified={ok => setVerifiedRoute(ok ? route : null)} />
```

Bloquear controles de ativação **e** o envio se `on && verifiedRoute !== route`; sempre permitir desligar. Limpar verificação ao alterar conexão ou tenant. Não executar a antiga transferência de instruções em paralelo. A UI usa a função `api(path, body)` existente, com sessão do operador e resposta `{data}` do bridge. Não enviar credenciais, texto de instruções, aprovação, plano nem IDs de agentes do navegador. `params.confirm` é intenção, não autorização.

## Contrato do cliente confiável

`makePlugin({hermes,sync,leadership:{open}})` exige também as duas dependências normais enquanto o worker usar `deps ?? ...`. Para produção, injetar `{open}` separadamente no registro se necessário. `open({context,base})` recebe o contexto autenticado do SDK; `open({base,readOnly:true})` é a versão de serviço somente leitura do job, sem simular usuário. `base={companyId,tenant,origin,connectionId}`. O cliente deve vincular esses dados ao recurso real, recusar perfis globais não reservados para o tenant e nunca encaminhar credenciais entre hosts. Métodos assíncronos:

- `authorize(scope)` → `true` apenas com autorização vigente do conselho para o ator, operação, empresa, tenant e perfil. `scope` contém `base` expandida, `source`, `adapter`, `linked`, `gateway`, `profile`, `op`. Exigir também permissão para ler as instruções na prévia. Login sozinho não basta.
- `create(scope)` → `{ok:true,name}`. Depois de reservar o nome no tenant, pode usar `createIsolatedProfile(ctx,base,scope.profile)`: POST oficial `/api/profiles`, sem clonagem, canais, skills, espelhamento de credenciais ou compartilhamento de autenticação. Nunca repetir automaticamente após timeout.
- `instructions(scope)` → `readLeadershipFile(get,scope)` com `get` autenticado por delegação do operador, restrito à origem Paperclip. Conferir que o arquivo pode ser divulgado ao operador e não contém segredos; o filtro local cobre apenas padrões comuns. `profileClient` lê SOUL.md usando o segredo administrativo já salvo. Para testes, `deps.leadership.profileClient` pode substituir essa fábrica.
- `plan(scope)` somente leitura → `{kind:'switch',target:source,gateway,revision}` se a identidade puder ser preservada. Caso contrário, o conselho cria e aprova separadamente um sucessor na mesma empresa, ainda sem papel de CEO. Retornar `{kind:'handoff',target,gateway,revision,switchUnavailable:true,approved:true}`. `revision` opaca deve vincular autorização, versão do agente, arquivo de origem e configuração do adaptador. Não aprovar solicitações pelo plugin.
- `probe({companyId,tenant,profile,gateway,target,phase,...})` → `{companyId,tenant,profile,gateway,agentId:target,ready:true,assignable:true}` a partir de um teste autenticado do perfil exato `/p/nome`, com validação de roteamento e elegibilidade para atribuições na empresa. `preflight` testa a configuração proposta antes de alterar cargos. `live` testa a configuração efetiva inclusive para o job. Nunca inferir prontidão apenas de HTTP 200 ou de um status local. Impor timeout e lista de destinos autorizados no cliente.
- `transition({...scope,...plan,ticket,expectedSoul,nextSoul})` é a fronteira de escrita do operador. Exigir idempotência, exclusão mútua entre workers, revalidação de aprovação e revisão, comparação de SOUL.md antes de gravar, leitura de volta, preservação do bundle e histórico e reversão segura em falha. Nunca desativar o original antes da verificação. Na sucessão, verificar o novo agente e encaminhamento de atribuições antes de transferir a função, preservando o original. Retornar `{verified:true,historyPreserved:true,instructionsPreserved:true}` apenas após comprovação. O worker relê SOUL.md, CEO e gateway independentemente. Resultado incerto mantém bloqueio até `reconciled({...scope,attempt})` atestar reconciliação externa e o usuário confirmar nova prévia.

## Limite da plataforma

**Bloqueio confirmado em servidor descartável e por inspeção do código.** No ensaio com duas organizações fictícias, o link solicitado para A gerou uma chave que também permitia consultar B. O login normal filtrou as organizações acessíveis. Nenhum desses mecanismos aprovou uma transição específica. No Paperclip v2026.1221.0 o [desafio de login](https://github.com/paperclipai/paperclip/blob/v2026.1221.0/server/src/services/board-auth.ts#L336-L363) prepara uma chave. `instance_admin_required` [exige que o aprovador seja administrador](https://github.com/paperclipai/paperclip/blob/v2026.1221.0/server/src/services/board-auth.ts#L461-L472). A aprovação do tipo `board` [registra uma chave vinculada ao usuário, com vencimento](https://github.com/paperclipai/paperclip/blob/v2026.1221.0/server/src/services/board-auth.ts#L634-L660). Isso pode autenticar chamadas administrativas; não é consentimento limitado a uma transição, perfil, conteúdo e revisão. A [alteração do agente](https://github.com/paperclipai/paperclip/blob/v2026.1221.0/server/src/routes/agents.ts#L1867-L1878) tem decisão própria `agent_config:update`. Não emitir chave de conselho ou agente para contornar a falta de aprovação.

O [login nativo do Hermes](https://hermes-agent.nousresearch.com/docs/guides/desktop-native-signin) usa um retorno local e código de uso único com PKCE (`hermes_cli/dashboard_auth/native_flow.py`, linhas 1–13 e 42). Não encontramos nessa interface uma concessão de servidor para o worker remoto do Paperclip. Uma sessão do navegador não substitui a conexão de serviço.

**Preparação por organização:** o [POST de configuração](https://github.com/paperclipai/paperclip/blob/v2026.1221.0/server/src/routes/plugins.ts#L2399-L2413) exige administrador da instância. Na configuração da própria empresa, junto da conexão, declare `authorizedGroups` como lista dos nomes que todos os operadores dessa empresa podem ver, por exemplo `["design"]`. Use `[]` para não expor nomes existentes. Revise a lista ao mudar de painel. Como alternativa, injete `makePlugin({authorizedGroups, leadership:{open}})`; a função de servidor `authorizedGroups({actor,companyId,origin,secretId})` substitui a lista, inclusive quando recusa. Não há autorização por parâmetros da tela. A leitura cruza os nomes liberados com os encontrados; na ausência de política não consulta o Hermes. Os nomes não concedem acesso a cartões nem reservam grupos. A reserva e a autorização da rota exata continuam obrigatórias em `open`.

`setup-status` detecta a política e o socket local ou uma implementação injetada. Não aprova operações. A versão local inclui `src/local-authority.js` para **vínculo já existente**, não para troca de adaptador. O teste de interface usa React e o SDK com dados fictícios. O ensaio separado `integration/paperclip.mjs` inicia os servidores reais.

`PluginAgentsClient` do SDK 2026.1221.0 não fornece troca de adaptador ou transferência de cargo. O upstream `v2026.1221.0`, `server/src/routes/agents.ts`, aceita seleção de adaptador no PATCH, mas isso não demonstra autorização delegada, preservação de instruções nem transação conjunta com Hermes. O PUT de SOUL.md em `hermes_cli/web_routers/profiles.py` faz substituição atômica do arquivo, não comparação condicional entre serviços. Portanto o plugin não faz PATCH direto, não inventa endpoints nem usa cookies do navegador no worker. Sem cliente de autoridade e prova, a operação permanece bloqueada. Esses recursos não são fornecidos pela sessão do painel; devem ser integrados pelo operador. Não houve validação em produção.

## Pareamento local incluído (experimental, Linux)

O operador escolhe a empresa, salva o grupo com os cartões desligados e solicita a identificação. Após revisar o perfil, confirma a operação. O navegador salva somente a configuração anterior e o identificador opaco `linkApproval` pelo POST administrativo da própria empresa. O servidor Paperclip valida a permissão de quem salva. O worker relê a configuração inteira, confere a prévia pessoal de cinco minutos e verifica a rota novamente. O identificador vincula a operação, o ator autenticado no início e no fim, a empresa, o grupo, a conexão, a revisão do adaptador e a sessão do pareamento. Uma opção marcada ou o valor isolado no POST não libera o job. O SDK não informa a identidade de quem gravou a configuração ao worker: o administrador pode aprovar uma revisão de um operador; isso não comprova que ambos sejam a mesma pessoa. Não usar para mudança de cargo.

Pré-requisito ainda manual para o mantenedor: no mesmo host, usuário Unix e instalação privada gravável do plugin, o processo do perfil já configurado deve iniciar `python companion/pair.py EMPRESA_UUID GRUPO AGENTE_UUID ORIGEM_DO_PAINEL http://127.0.0.1:PORTA/p/PERFIL --approve` no ambiente Python do Hermes. A credencial do gateway deve já estar disponível no ambiente local desse processo, nunca em argumento, tela ou mensagem. O processo não aceita um host remoto nem segue redirects. Não conceder ao worker acesso ao ambiente do gateway. Exige perfil não padrão e vínculo preexistente. Não usar diretório compartilhado com usuários não confiáveis. O socket Unix fica em `.clipspan/` na raiz da instalação; o caminho completo precisa caber no limite do sistema.

O consentimento local autoriza uma sessão de teste vazia de nome aleatório, sem modelo ou tarefa. O complemento a cria na base do perfil exato e lê o título imprevisível pela API autenticada `/p/PERFIL/api/sessions/ID`. Só remove a própria sessão intacta e vazia ao encerrar normalmente. Falha abrupta pode deixar essa sessão; não apague sessões com conteúdo. Ctrl+C ou uma hora encerram a autorização. Um novo processo exige nova revisão. A política limita o grupo e dois bloqueios locais impedem pareamentos simultâneos na mesma instalação por empresa ou perfil. Não é uma reserva distribuída entre servidores.

O worker usa `getAgentWorkEligibility` da versão instalada do Paperclip, a mesma regra usada em `server/src/services/agent-assignability.ts:118–128`, exige elegibilidade para atribuição e invocação, e repete a prova antes de cada ciclo. Isso testa o encaminhamento e a elegibilidade, **não** o processamento de uma tarefa ou a validade de uma conta de modelo. O teste nativo do adaptador (`gateway/server/test.js:115–149`) sozinho verifica `/health`, insuficiente para identificar o perfil. Desligar pela tela retira a aprovação. Para revogação imediata do pareamento, encerre o complemento.

### Repetição sem produção

Node 24, Python com Hermes e diretório temporário privado dentro do repositório. Rode `npm run build`. Instale React 19, react-dom 19 e jsdom 26 em `.qa-local` como em `integration/setup-ui.test.js`. Para o ensaio separado instale `@paperclipai/server@2026.1221.0` com `npm install --prefix .qa-local/pc --ignore-scripts` e, no Linux x64, `npm --prefix .qa-local/pc rebuild @embedded-postgres/linux-x64` (somente os links do PostgreSQL, sem instalar recursos Copilot). Execute `TMPDIR="$PWD/.qa-local" node --test --test-concurrency=1 test/*.test.js integration/*.test.js` e `node integration/paperclip.mjs`. O ensaio usa Paperclip `local_trusted` no loopback, PostgreSQL incorporado, empresa e segredos descartáveis. **Não** testa login multiusuário, SSO ou delegação do navegador. A preparação de segredos de teste não é um instalador para produção.
