# Clipspan · Guia rápido

Plugin comunitário para o Paperclip. O Hermes continua sendo sua interface de conversa. Você não precisa instalar outro plugin nele. [Baixe o pacote](https://github.com/tiagotalbuquerque/clipspan/releases/latest) e siga a [instalação](../README.md#install-the-prebuilt-package) no servidor do Paperclip, não no computador que só abre a interface.

## Antes de conectar

- **Quer falar com o mesmo Chief pelo Hermes?** Conecte o perfil correto como agente externo pelo Hermes Gateway em cada organização. Confira identidade, perfil e permissão de delegar. Faça um pedido interno de teste e verifique a tarefa no Paperclip. A lista de agentes cadastrados não confirma que estão online. O plugin não substitui Chiefs, não transfere conversas e não cria uma segunda equipe. O espelhamento pode funcionar sem essa etapa.
- O servidor precisa alcançar a [API autenticada de Kanban do painel Hermes](hermes.md). Não é a chave da API de modelos. Confira se o painel aponta para o mesmo quadro que você verá no aplicativo. Em Docker, o endereço local pertence ao contêiner. Não exponha o painel à internet. A credencial dá acesso amplo: use um ambiente confiável e guarde o valor nos Segredos do Paperclip.
- Reserve o quadro `paperclip`. Não vincule pastas reais nem agentes executores. **Tenant é filtro, não permissão.** Se os participantes não podem ver os dados uns dos outros, não use um quadro compartilhado. Leia [Segurança](../SECURITY.md).

## Primeira sincronização

Abra Clipspan na barra lateral como administrador. Selecione uma organização e um tenant exclusivo. Não reutilize esse nome para outra equipe. A opção **Acompanhar** traz as tarefas para o Hermes; se você alterar um cartão espelhado, o próximo ciclo restaura os campos originais. Em **Bidirecional**, tarefas novas e alterações compatíveis também voltam para a empresa selecionada. **Desligada** para a integração sem apagar as cópias.

Escolha o segredo, mantenha a simulação ligada e salve. Verifique os registros do servidor. Para ativar, desmarque a simulação, confirme e salve novamente. Repita só nas organizações desejadas. O agendamento roda a cada cinco minutos. A execução manual do administrador também verifica as demais organizações ativas.

O primeiro ciclo real cria o quadro Paperclip sem mudar o quadro padrão. Cartões preexistentes não são publicados automaticamente. Para criar uma tarefa no Hermes depois da primeira sincronização, escolha o quadro Paperclip, o tenant cadastrado, workspace temporário e deixe o responsável vazio. Atribua e execute no Paperclip. Preserve a primeira linha da descrição, com identificador, estado e projeto quando informado.

O plugin sincroniza título, descrição, prioridade e estados compatíveis. Não transfere comentários, arquivos, aprovações ou chats. Não conclua pelo espelho uma tarefa em execução ou revisão. Em caso de conflito, confira o original e iguale os valores manualmente. Se a criação ficar sem confirmação, não apague o estado para tentar novamente: pause a rota e confira os dois lados. [Regras completas](../README.md#scope-and-failure-behavior).
