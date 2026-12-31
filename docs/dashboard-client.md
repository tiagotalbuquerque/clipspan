# Acesso ao painel para o passo de liderança

O formulário em `src/ui.jsx` monta `LeadershipStep`. A interface exige confirmação e o worker verifica o vínculo antes de cada sincronização, inclusive simulações. Sem a autoridade delegada descrita em `leadership.md`, a versão de desenvolvimento bloqueia o processo.

**Somente no worker**, após validar o administrador, a organização, o perfil de destino e a aprovação específica da operação:

```js
import { profileClient } from './profile-client.js'
const cfg = await ctx.config.get(context.companyId)
const client = await profileClient(ctx, context, cfg, profile)
const previous = await client.readSoul()
```

Use o `context` entregue à ação pelo SDK, nunca dados de autenticação de `params`. `profileClient` confere o usuário e a empresa, compara a configuração salva, resolve `token` via `ctx.secrets.resolve` com escopo da empresa e aceita somente a raiz HTTPS ou HTTP local. Não presume autoridade administrativa nem autorização para alterar o perfil. A sessão da aba **Entrar no Hermes** não é uma credencial do worker.

O cliente é efêmero e limitado a `readSoul()` e `writeSoul(content)` de um perfil existente não padrão. Não devolva o conteúdo ou o cliente à UI. Veja `src/instructions.js` para consentimento de uso único, verificação de alterações concorrentes e releitura. Para criação, `createIsolatedProfile` em `src/leadership.js` usa o POST dedicado `/api/profiles` apenas após reserva do nome pela autoridade e consentimento. Não reutiliza o painel temporário de grupo nem expõe URLs, cabeçalhos ou métodos arbitrários à ação. O ensaio `--migration` testa o contrato em laboratório, não habilita a criação no pareamento padrão. Não reutilize o cliente Kanban para perfis.
