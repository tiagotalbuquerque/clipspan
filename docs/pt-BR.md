# Clipspan · Guia rápido

Plugin comunitário, sem endosso oficial. [Baixe os três arquivos da prévia](https://github.com/tiagotalbuquerque/clipspan/releases/tag/v0.2.1) no servidor de teste do Paperclip. Para testar pela tela, siga o [roteiro curto](primeiros-passos.md).

## Instalação local

Use Linux, Python 3.12+, Node 24.11+, Hermes com painel e CLI Paperclip 2026.1221.0 autenticada como administrador **na instância descartável**. Crie uma tarefa fictícia na empresa de teste. Exija liderança já vinculada a um perfil Hermes dedicado, não padrão. Em pasta privada de caminho curto com os três arquivos revisados:

```sh
sha256sum -c SHA256SUMS && python3 install.py paperclip-plugin-clipspan-0.2.1.tgz
```

A soma verifica integridade, não autoria. O instalador recusa destinos existentes e chama a CLI local. Preserve `clipspan-0.2.1/package` e entre nessa pasta para os próximos comandos. Se falhar, confira o estado antes de repetir. Docker, Desktop real, execução pelo modelo e ida e volta completa não foram validados.

**Migração e reversão:** não há atualização automática nem criação de perfil ou transferência de liderança neste pacote. Não reaproveite configurações, concessões ou quadros em uso. Antes do teste, guarde uma cópia da instância descartável e do estado do plugin. Para desfazer, salve **Desligada**, encerre os dois complementos com Ctrl+C, desabilite o plugin e restaure a cópia isolada se necessário. Desligar não apaga cartões. Confira o destino antes de descartar o laboratório.

### Painel novo, sem copiar chaves

O administrador abre Clipspan e escolhe a organização. O pedido copiável informa o identificador; nada é enviado automaticamente. Na raiz do plugin instalado, no mesmo host e usuário Unix do worker, execute **`node dist/connect.js EMPRESA_UUID GRUPO --approve`**. Use o identificador do pedido e um nome de grupo exclusivo aprovado. Requer Python com Hermes e dependências do painel (`HERMES_PYTHON` ou `python`), instalação privada, `.clipspan` gravável pelo usuário e caminho curto para socket Unix. Se o diretório for somente leitura, o mantenedor pode preparar apenas `.clipspan` em volume privado 0700; não altere permissões do código. Não use contas compartilhadas com processos não confiáveis.

Este complemento experimental inicia um painel Hermes separado em loopback, sem copiar perfis ou importar quadros. Reutiliza os dados locais da mesma empresa e grupo em `.clipspan/`. O processo gera a credencial, restringe o cliente ao quadro `paperclip` desse grupo e não fornece a chave ao navegador ou ao worker. O identificador da concessão na configuração não é uma chave. A conta Unix é a fronteira de confiança. Os usuários da empresa podem ver o nome aprovado. Não é uma autorização nativa do Hermes ou acesso ao painel já em uso.

Quando aparecer `READY`, recarregue o Clipspan, confira empresa e grupo e escolha **Conectar e salvar grupo sem ativar cartões**. O servidor do Paperclip exige administrador para gravar; a tela relê a configuração e o worker testa o acesso. Ctrl+C revoga; a autorização dura no máximo uma hora. Para renovar, desligue os cartões, inicie novamente, recarregue, confirme e refaça a verificação da liderança. Uma interrupção abrupta pode exigir revisão de processo e socket pelo mantenedor. O [pareamento da liderança](leadership.md#pareamento-local-incluído-experimental-linux) é separado e usa a origem exibida do painel. Uma ação da empresa não consulta outras organizações: o job verifica conflitos entre configurações antes de sincronizar. Não existe reserva atômica entre instâncias.

## Configuração guiada

Confira os [pré-requisitos do servidor](leadership.md#limite-da-plataforma). Não substitua uma integração ativa por esta versão.

1. Abra **Clipspan** na barra lateral do Paperclip. Selecione a organização. Se aparecer **Configuração pausada**, encaminhe o pedido exibido ao administrador. Não procure uma chave nem aprove um acesso geral para tentar destravar a tela.
2. Se o acesso já estiver preparado, os grupos aparecem sem digitar uma chave. Para entrar no painel, confira o destino e use **Entrar no Hermes**. Informe a senha apenas no próprio Hermes.
3. Escolha um grupo liberado. Se houver apenas um, confira a sugestão. Clique em **Salvar grupo sem ativar cartões**. Não digite nomes livres. No painel isolado a confirmação anterior já salva o grupo; o primeiro cartão só aparece após ativação.
4. Verifique a liderança conforme abaixo. Só depois escolha como acompanhar as tarefas e mantenha **Testar sem gravar cartões** marcado.

**Entrar no painel não autoriza a sincronização.** O [login nativo do Desktop](https://hermes-agent.nousresearch.com/docs/guides/desktop-native-signin) devolve um código a um aplicativo local, não ao servidor remoto do Paperclip. O Clipspan não lê cookies nem recebe sua senha. Sem conexão de serviço aprovada, peça ajuda ao administrador. O link administrativo da CLI não é limitado a uma empresa e não é oferecido.

**Só para o administrador:** com os serviços habilitados, informe a raiz HTTPS do painel e use **Avançado · conectar com chave salva** para selecionar a referência da empresa em Segredos. Confira o destino e clique em **Salvar conexão e buscar grupos**. Isso não ativa cartões. A lista exibe apenas os nomes liberados encontrados nos quadros padrão e Paperclip, respeitando maiúsculas e minúsculas. Não há lista automática de perfis.

## Antes de conectar

- O servidor precisa alcançar a [API autenticada de Kanban do painel Hermes](hermes.md). Não é a chave da API de modelos. Confira se o painel aponta para o mesmo quadro que você verá no aplicativo. Em Docker, o endereço local pertence ao contêiner. Não exponha o painel à internet. A credencial dá acesso amplo: use um ambiente confiável e guarde o valor nos Segredos do Paperclip.
- Reserve o quadro `paperclip`. Não vincule pastas reais nem agentes executores. **Tenant é filtro, não permissão.** Se os participantes não podem ver os dados uns dos outros, não use um quadro compartilhado. Leia [Segurança](../SECURITY.md).

## Confirmar a liderança antes de sincronizar

Clique em **Identificar liderança atual**. A busca usa o papel registrado no Paperclip, não o nome da pessoa. Confira o perfil já vinculado, clique em **Revisar e testar perfil** e confirme só se o destino estiver correto. A autorização administrativa vale para essa revisão. Não copia instruções nem altera cargos. Você pode desligar os cartões mesmo se a verificação falhar.

**Limite desta versão de desenvolvimento:** o [pareamento local incluído](leadership.md) exige preparação no servidor, dura até uma hora e só valida um vínculo Hermes existente. Se expirar, desligue os cartões e refaça a verificação depois do novo pareamento. A criação de perfil e a transferência de liderança nativa não estão disponíveis no pacote padrão. A descrição da cópia abaixo só se aplica a uma integração que implemente a transição segura.

A cópia é feita uma vez por confirmação, em um bloco do `SOUL.md`. A sincronização agendada de cartões nunca altera esse bloco. Uma edição local dentro do bloco interrompe a próxima cópia. Outra organização não pode substituir o bloco. Não há transferência de chats, permissões, arquivos citados nem credenciais. O plugin não cria um `AGENTS.md` separado. Para desfazer, restaure o backup ou retire o bloco completo. Se o arquivo de origem estiver vazio ou ausente, selecione a origem correta em vez de usar o agente externo como fonte.

## Primeira sincronização

Abra Clipspan na barra lateral como administrador. Selecione uma organização e um tenant exclusivo. Não reutilize esse nome para outra equipe. A opção **Acompanhar** traz as tarefas para o Hermes; se você alterar um cartão espelhado, o próximo ciclo restaura os campos originais. Em **Bidirecional**, tarefas novas e alterações compatíveis também voltam para a empresa selecionada. **Desligada** para a integração sem apagar as cópias.

Salve em modo de teste e peça ao administrador que confira os registros do servidor. Para ativar, desmarque a simulação, confirme e salve novamente. Repita só nas organizações desejadas. O agendamento roda a cada cinco minutos. A execução manual do administrador também verifica as demais organizações ativas.

O primeiro ciclo real cria o quadro Paperclip sem mudar o quadro padrão. Cartões preexistentes não são publicados automaticamente. Para criar uma tarefa no Hermes depois da primeira sincronização, escolha o quadro Paperclip, o tenant cadastrado, workspace temporário e deixe o responsável vazio. Atribua e execute no Paperclip. Preserve a primeira linha da descrição, com identificador, estado e projeto quando informado.

O plugin sincroniza título, descrição, prioridade e estados compatíveis. Não transfere comentários, arquivos, aprovações ou chats. Não conclua pelo espelho uma tarefa em execução ou revisão. Em caso de conflito, confira o original e iguale os valores manualmente. Se a criação ficar sem confirmação, não apague o estado para tentar novamente: pause a rota e confira os dois lados. [Regras completas](../README.md#scope-and-failure-behavior).