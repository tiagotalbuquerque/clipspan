import React from 'react'
import { dashboardAddress } from './dashboard.js'
import { LeadershipStep } from './leadership-step.jsx'
import { createSwitchProfile, reviewSwitch } from './operator.js'
import { startSignIn, takeReturn } from './sign-in.js'
function SwitchStep({ plugin, companyId, pairedProfile, linked, migration }) {
  const [profile, edit] = React.useState(pairedProfile ?? ''),
    [draft, propose] = React.useState(null),
    [plan, set] = React.useState(null),
    [accepted, accept] = React.useState(false),
    [busy, lock] = React.useState(false),
    [message, say] = React.useState('')
  React.useEffect(() => {
    if (!linked) return
    const timer = setTimeout(()=>run('review'),0)
    return ()=>clearTimeout(timer)
  }, [linked])
  async function run(op) {
    if (busy) return
    lock(true)
    say('')
    try {
      if (op === 'create') {
        edit(await createSwitchProfile(plugin, companyId, draft, accepted))
        say('Perfil criado e selecionado. Inicie o gateway exclusivo e o pareamento antes de revisar.')
      } else if (op === 'review') set(await reviewSwitch(plugin, companyId, profile))
      else if (op === 'cancel') {
        await plan.cancel()
        set(null)
      } else if (accepted && op === 'approve') {
        await plan.approve(true)
        migration?.(true)
        set({ ...plan, applied: true })
        say(
          'Troca verificada. Antes de sair, decida se deseja reverter. Para liberar cartões, confirme o vínculo separadamente.',
        )
      } else if (accepted && op === 'undo') {
        await plan.undo(true)
        migration?.(false)
        set(null)
        say('Adaptador e SOUL.md restaurados. Cartões desligados.')
      }
    } catch {
      set(null)
      say(op === 'create'
        ? 'Criação não confirmada nesta migração. Confira a autorização local, o nome e os vínculos antes de repetir.'
        : 'Não foi possível confirmar. Não repita. Confira histórico, autorização, perfil e cópia de SOUL.md.',
      )
    } finally {
      propose(null)
      accept(false)
      lock(false)
    }
  }
  return (
    <fieldset disabled={busy}>
      <legend>Migrar o mesmo CEO · teste local</legend>
      {draft !== null ? (
        <>
          <label>Nome do novo perfil <input value={draft} onChange={e => {
            propose(e.target.value)
            accept(false)
          }} /></label>
          <label><input type="checkbox" checked={accepted} onChange={e => accept(e.target.checked)} />
            Autorizo criar {draft} sem copiar credenciais. Reverter o CEO não exclui este perfil.
          </label>
          <button type="button" disabled={!accepted || !draft} onClick={() => run('create')}>Criar e selecionar</button>
          <button type="button" onClick={() => { propose(null); accept(false) }}>Cancelar criação</button>
        </>
      ) : !plan ? (
        <>
          {!pairedProfile && <button type="button" onClick={() => { propose(''); accept(false); say('') }}>Criar perfil para migração</button>}
          <label>
            Perfil reservado <input readOnly={!!pairedProfile} value={profile} onChange={(e) => edit(e.target.value)} />
          </label>
          <button type="button" disabled={!profile} onClick={() => run('review')}>
            Revisar migração
          </button>
        </>
      ) : (
        <>
          <p>
            {plan.name} · {plan.sourceType} → {plan.gateway} · {plan.profile}
          </p>
          <p>
            AGENTS.md em SOUL.md. A prévia vale cinco minutos. Se sair, reconecte para reverter antes de revogar.
          </p>
          <pre style={{ whiteSpace: 'pre-wrap' }}>{plan.preview}</pre>
          <label>
            <input type="checkbox" checked={accepted} onChange={(e) => accept(e.target.checked)} />{' '}
            Autorizo {plan.applied ? 'a reversão' : 'esta troca e a restauração em caso de falha'}{' '}
            nesta empresa.
          </label>
          <button
            type="button"
            disabled={!accepted}
            onClick={() => run(plan.applied ? 'undo' : 'approve')}
          >
            {plan.applied ? 'Reverter migração' : 'Migrar CEO'}
          </button>
          {!plan.applied && (
            <button type="button" onClick={() => run('cancel')}>
              Cancelar migração
            </button>
          )}
        </>
      )}
      <p role="status">{busy ? 'Verificando…' : message}</p>
    </fieldset>
  )
}

async function api(path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch('/api/' + path, {
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(45000),
    redirect: 'error',
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw Error(String(res.status))
  return res.json()
}
const field = {
  display: 'block',
  marginTop: 6,
  padding: 10,
  borderRadius: 6,
  border: '1px solid #8888',
  width: '100%',
  background: 'var(--background, Canvas)',
  color: 'inherit',
}
const section = { display: 'grid', gap: 12, padding: '18px 0', borderTop: '1px solid #8885' }
const modes = [
  ['off', 'Desligada', 'Mantém os cartões anteriores, sem novas alterações.'],
  [
    'observe',
    'Só acompanhar no Hermes',
    'O Paperclip envia cartões ao Hermes. Alterações locais podem ser substituídas.',
  ],
  [
    'bidirectional',
    'Atualizar nos dois sentidos',
    'Cartões novos e edições no Hermes também podem alterar esta organização.',
  ],
]
function BoardConsent({companyId,plugin,tenant}) {
  const [mode,choose]=React.useState('observe'), [active,set]=React.useState(null)
  const [preview,show]=React.useState(null), [busy,lock]=React.useState(false), [error,say]=React.useState('')
  async function act(op){
    lock(true);say('');show(null)
    try {
      const {data}=await api(`plugins/${encodeURIComponent(plugin)}/bridge/action`,{
        key:'hermes-cards',companyId,params:{companyId,op,mode,nonce:preview?.nonce,confirm:op==='enable'},
      })
      if (op==='preview' && data?.nonce) show(data)
      else if (modes.some(([key])=>key===data?.mode)) set(data.mode)
      else throw Error()
    } catch {say('Não foi possível confirmar. Confira o vínculo e a autorização, depois atualize o estado.')}
    finally{lock(false)}
  }
  React.useEffect(()=>{act('status')},[companyId,tenant])
  return <fieldset disabled={busy}>
    <legend>Cartões · quadro exclusivo {tenant}</legend>
    <p>{active===null?'Verificando…':active==='off'?'Sincronização desligada.':`Sincronização autorizada: ${modes.find(([k])=>k===active)[1]}.`}</p>
    {active==='off' && <>
      <label>Direção <select value={mode} onChange={e=>{choose(e.target.value);show(null)}}>
        {modes.slice(1).map(([k,label])=><option key={k} value={k}>{label}</option>)}
      </select></label>
      <p>{modes.find(([k])=>k===mode)[2]} A prévia lê os cartões sem alterá-los. A autorização vale também para cartões futuros durante esta sessão.</p>
      <button type="button" onClick={()=>act('preview')}>Prévia dos cartões</button>
      {preview && <div><p>Criações: {preview.created} · atualizações: {preview.updated} · sem mudança: {preview.unchanged}</p>
        <button type="button" onClick={()=>act('enable')}>Autorizar sincronização neste quadro</button>
        <button type="button" onClick={()=>act('off')}>Cancelar prévia</button></div>}
    </>}
    {active!=='off' && <button type="button" onClick={()=>act('off')}>Desligar cartões</button>}
    {error && <p role="alert">{error} <button type="button" onClick={()=>act('status')}>Atualizar estado</button></p>}
  </fieldset>
}

function DashboardLogin({ companyId, plugin, returning }) {
  const [paired, select] = React.useState(null)
  const [providerUrl, provider] = React.useState(null)
  const [linked, migration] = React.useState(false)
  const [status, report] = React.useState('')
  const [pending, wait] = React.useState(false)
  const current = React.useRef(null)
  React.useEffect(() => () => current.current?.abort(), [])
  React.useEffect(() => {
    if (returning?.current || !returning) return
    let active = true
    api('auth/get-session').then(({user})=>api(`plugins/${encodeURIComponent(plugin)}/bridge/action`,{
      key:'hermes-signin',companyId,params:{companyId,operator:user.id,origin:location.origin,op:'session'},
    })).then(({data})=>{
      if (!active || current.current) return
      if (data?.authenticated) {
        migration(data.linked)
        report(`Autorização ativa: ${data.profile} · ${data.tenant}. Use Reconectar para verificar o destino.`)
      } else if (data?.cleanup) report('Limpeza pendente. Repita a revogação para concluir.')
    }).catch(()=>{if (active && !current.current) report('Sessão não confirmada. Entre novamente para renovar.')})
    return ()=>{ active=false }
  },[companyId,plugin,returning])
  React.useEffect(() => {
    if (returning?.current?.companyId !== companyId) return
    const timer = setTimeout(() => {
      const result = returning.current
      returning.current = null
      if (result) run(result)
    }, 0)
    return () => clearTimeout(timer)
  }, [companyId, plugin, returning])
  async function run(mode) {
    if (current.current) return
    const controller = new AbortController()
    current.current = controller
    provider(null)
    wait(true)
    report(mode === 'revoke' ? 'Revogando…' : mode === 'resume' ? 'Verificando autorização, rota e perfil…' : 'Confirme a empresa e o perfil no Hermes.')
    try {
      const result = await startSignIn(api, plugin, companyId, controller.signal, mode)
      if (result.redirecting) return
      provider(result.providerUrl)
      if (result.paired || result.revoked) migration(!!result.linked)
      select(result.paired && (result.providerReady || result.linked) ? result : null)
      report(result.denied ? 'Conexão recusada.' : result.revoked ? 'Consentimento revogado.' :
        `Autenticado no Hermes. Perfil ${result.profile} confirmado no grupo ${result.tenant}. ` + (result.providerReady
          ? 'Revise a migração separadamente.'
          : 'Provedor indisponível. Migração bloqueada. ' + (result.providerUrl ? 'Autorize o provedor no Hermes e use Reconectar.' : 'Reconecte quando o modelo local responder.')))
    } catch {
      if (mode === 'revoke') select(null)
      report(controller.signal.aborted ? 'Cancelado.' : mode === 'revoke' ? 'Limpeza não confirmada. Se o CEO usa a rota, reconecte e reverta a migração antes de repetir a revogação.' : 'Autorização não confirmada. Se já autorizou, use Reconectar. Se expirou, entre novamente. Se AGENTS.md mudou, revogue o consentimento anterior antes de entrar novamente.')
    } finally {
      current.current = null
      wait(false)
    }
  }
  return <div>
    <p>Use sua conta somente na janela do Hermes. A configuração inativa anterior será guardada para a desconexão. Entrar não ativa cartões.</p>
    <button type="button" disabled={pending} onClick={() => run('begin')}>Entrar no Hermes</button>
    <button type="button" disabled={pending} onClick={() => run('tab')}>Entrar nesta aba</button>
    <button type="button" disabled={pending} onClick={() => run('resume')}>Reconectar</button>
    {pending ? <button type="button" onClick={() => current.current?.abort()}>Cancelar</button> :
      <button type="button" disabled={linked} onClick={() => run('revoke')}>Revogar consentimento</button>}
    {linked && <p>Reverta a migração antes de desconectar para não deixar o CEO sem acesso.</p>}
    <p role="status">{status}</p>
    {providerUrl && <a href={providerUrl} target="_blank" rel="noreferrer">Autorizar provedor no Hermes</a>}
    {paired && <SwitchStep key={paired.profile} plugin={plugin} companyId={companyId} pairedProfile={paired.profile} linked={paired.linked} migration={migration} />}
    {paired && linked && !pending && <BoardConsent key={paired.tenant} companyId={companyId} plugin={plugin} tenant={paired.tenant} />}
  </div>
}

function Organization({ org, plugin, returning }) {
  const id = org.id,
    endpoint = `plugins/${encodeURIComponent(plugin)}`
  const config = () =>
    api(`${endpoint}/config?companyId=${encodeURIComponent(id)}`).then((x) => x?.configJson ?? {})
  const [form, set] = React.useState(null),
    [message, notify] = React.useState('Carregando…'),
    [busy, lock] = React.useState(false)
  const [advanced, showAdvanced] = React.useState(false),
    [secrets, list] = React.useState([]),
    [secretNote, explain] = React.useState('')
  const [lookup, report] = React.useState({ names: [], state: 'idle' }),
    [refresh, bump] = React.useReducer((n) => n + 1, 0)
  const [verified, verify] = React.useState(null)
  const [services, check] = React.useState(null)
  React.useEffect(() => {
    let active = true
    api(`${endpoint}/bridge/action`, { key: 'setup-status', companyId: id, params: {} })
      .then(({ data }) => {
        if (active) check(data ?? {})
      })
      .catch(() => {
        if (active) check({ failed: true })
      })
    return () => {
      active = false
    }
  }, [endpoint, id])
  const available = services?.groups === true
  const discover = () =>
    api(`${endpoint}/bridge/action`, { key: 'discover-tenants', companyId: id, params: {} })
  React.useEffect(() => {
    if (!advanced) return
    let active = true
    explain('Carregando nomes das chaves…')
    api(`companies/${id}/secrets`)
      .then((rows) => {
        if (active) {
          list(rows.map(({ id, name }) => ({ id, name })))
          explain('')
        }
      })
      .catch(() => {
        if (active) explain('Confira as permissões para acessar os segredos desta empresa.')
      })
    return () => {
      active = false
    }
  }, [advanced, id])
  React.useEffect(() => {
    let active = true
    config()
      .then((saved) => {
        if (!active) return
        const route = saved.companies?.find((c) => c.companyId === id)
        set({
          saved,
          baseUrl: saved.baseUrl ?? '',
          secret: saved.token?.secretId ?? '',
          tenant: route?.tenant ?? '',
          mode: saved.enabled && route ? (route.mode ?? 'observe') : 'off',
          preview: saved.dryRun !== false,
          ack: false,
        })
        notify('')
      })
      .catch(() => {
        if (active)
          notify('Não foi possível abrir a configuração. Confira seu acesso de administrador.')
      })
    return () => {
      active = false
    }
  }, [id, plugin])
  const connected =
    (!!form?.secret || !!form?.saved.localGrant) &&
    !!form.baseUrl &&
    form.secret === (form.saved.token?.secretId ?? '') &&
    form.baseUrl === form.saved.baseUrl
  React.useEffect(() => {
    if (!connected || services?.groups !== true || services?.signIn) {
      report({ names: [], state: 'idle' })
      return
    }
    let active = true
    report({ names: [], state: 'loading' })
    discover()
      .then(({ data }) => {
        if (!Array.isArray(data?.tenants)) throw Error('missing')
        if (active) {
          report({ names: data.tenants, state: 'ok' })
          set((current) =>
            !current.saved.companies?.some((c) => c.companyId === id) && data.tenants.length === 1
              ? { ...current, tenant: data.tenants[0] }
              : current,
          )
        }
      })
      .catch(() => {
        if (active) report({ names: [], state: 'failed' })
      })
    return () => {
      active = false
    }
  }, [connected, id, plugin, refresh, services])
  if (!form) return <p role="status">{message}</p>
  const { saved, baseUrl, secret, tenant, mode, ack, preview } = form
  if (services?.signIn && !saved.enabled) return <section style={section}>
    <strong>2. Conectar {org.name} ao Hermes</strong>
    <DashboardLogin key={id} companyId={id} plugin={plugin} returning={returning} />
  </section>
  const route = saved.companies?.find((c) => c.companyId === id)
  const offer = services?.offer
  const canPair =
    offer &&
    !saved.enabled &&
    !saved.token &&
    (!route || route.tenant === offer.tenant) &&
    (!saved.baseUrl || saved.localGrant) &&
    offer.grant !== saved.localGrant
  const address = dashboardAddress(baseUrl)
  const valid =
    !!address.href && address.href === address.origin + '/' && !!(secret || saved.localGrant)
  const linked = connected && valid && lookup.state === 'ok'
  const chosen = !!tenant && lookup.names.includes(tenant)
  const prepared = available && linked && chosen && route?.tenant === tenant
  const ready = prepared && services?.leadership === true
  const key = JSON.stringify([id, baseUrl, secret, saved.localGrant, tenant, refresh])
  const enabled = mode !== 'off',
    canActivate = ready && verified === key
  const canSave = enabled ? canActivate && (preview || ack) : saved.enabled === true
  const requestText = `Prepare a conexão do Clipspan para ${org.name} e habilite apenas os grupos autorizados. Para um painel novo e isolado, use o complemento local com a organização ${id} e um grupo aprovado.`
  function edit(patch) {
    if ('tenant' in patch || 'secret' in patch || 'baseUrl' in patch) verify(null)
    set({ ...form, ...patch, ack: false })
    notify('')
  }
  async function save(step) {
    if (busy) return
    const pairing = step === 'pair'
    if (pairing ? !canPair : !available && (step !== 'cards' || enabled)) return
    const connection = step === 'connection',
      group = step === 'group',
      activation = step === 'cards' && enabled
    if (connection && (!valid || saved.enabled || saved.localGrant)) return
    if (
      group &&
      (!linked ||
        !chosen ||
        route ||
        saved.enabled ||
        !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(tenant))
    )
      return
    if (activation && !canSave) return
    lock(true)
    notify('Salvando…')
    try {
      if (pairing) {
        const { data } = await api(`${endpoint}/bridge/action`, {
          key: 'setup-status',
          companyId: id,
          params: {},
        })
        if (JSON.stringify(data.offer) !== JSON.stringify(offer)) throw Error('expired')
      }
      if ((group || activation) && !(await discover()).data.tenants.includes(tenant)) {
        verify(null)
        bump()
        notify('Grupo não autorizado. Confira o acesso e escolha novamente.')
        return
      }
      if (JSON.stringify(await config()) !== JSON.stringify(saved)) {
        verify(null)
        notify('A configuração mudou. Recarregue antes de salvar.')
        return
      }
      const next = { ...saved, enabled: activation }
      if (connection || pairing || group) delete next.instructions
      if (!activation) delete next.linkApproval
      if (pairing) {
        Object.assign(next, {
          baseUrl: offer.origin,
          localGrant: offer.grant,
          authorizedGroups: [offer.tenant],
          dryRun: true,
          companies: [
            ...(saved.companies ?? []).filter((c) => c.companyId !== id),
            { companyId: id, tenant: offer.tenant, mode: 'off' },
          ],
        })
      }
      if (connection) {
        next.baseUrl = baseUrl
        next.token = { type: 'secret_ref', secretId: secret, version: 'latest' }
      }
      if (group || activation) {
        next.dryRun = group || preview
        next.companies = [
          ...(saved.companies ?? []).filter((c) => c.companyId !== id),
          { companyId: id, tenant, mode: group ? 'off' : mode },
        ]
      }
      await api(`${endpoint}/config`, { companyId: id, configJson: next })
      const actual = await config(),
        actualRoute = actual.companies?.find((c) => c.companyId === id)
      if (
        actual.enabled !== activation ||
        actual.baseUrl !== next.baseUrl ||
        actual.token?.secretId !== next.token?.secretId
      )
        throw Error('config')
      if (
        (group || activation) &&
        (actualRoute?.tenant !== tenant ||
          actualRoute?.mode !== (group ? 'off' : mode) ||
          actual.dryRun !== next.dryRun)
      )
        throw Error('route')
      if (pairing) {
        if (
          actual.localGrant !== offer.grant ||
          actualRoute?.tenant !== offer.tenant ||
          actualRoute.mode !== 'off' ||
          actual.dryRun !== true ||
          actual.authorizedGroups?.[0] !== offer.tenant
        )
          throw Error()
        verify(null)
        check({ ...services, groups: true })
        edit({
          saved: actual,
          baseUrl: actual.baseUrl,
          secret: '',
          tenant: offer.tenant,
          preview: true,
          mode: 'off',
        })
        notify('Grupo salvo. Verificando o acesso do servidor. Cartões desligados.')
        return
      }
      edit({ saved: actual })
      notify(
        connection
          ? 'Conexão salva. Confira a leitura dos grupos.'
          : group
            ? 'Grupo salvo. Os cartões continuam desligados.'
            : !enabled
              ? 'Sincronização desligada.'
              : preview
                ? 'Teste salvo. Confira os registros do próximo ciclo.'
                : 'Sincronização salva. O servidor verificará a liderança antes de cada ciclo.',
      )
    } catch (error) {
      verify(null)
      notify(
        error.message === '403'
          ? 'Somente um administrador da instância pode salvar. Peça que abra o Clipspan nesta organização.'
          : 'Não foi possível confirmar a gravação. Recarregue antes de tentar novamente e confira a sessão e as permissões.',
      )
    } finally {
      lock(false)
    }
  }
  return (
    <form noValidate onSubmit={(e) => e.preventDefault()}>
      <fieldset disabled={busy} style={{ border: 0, padding: 0, minWidth: 0 }}>
        <section style={section}>
          <strong>2. Conectar o Hermes</strong>
          {!services ? (
            <p role="status">Verificando o que está disponível…</p>
          ) : (
            !canPair &&
            !available && (
              <aside role="alert">
                <b>Configuração pausada · {org.name}</b>
                {services.failed ? (
                  <p>Confira sua sessão no Paperclip e recarregue a página.</p>
                ) : (
                  <>
                    <p>Não procure chaves. Envie este pedido ao administrador:</p>
                    <blockquote>{requestText}</blockquote>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(requestText)
                          notify('Pedido copiado. Nada foi enviado.')
                        } catch {
                          notify('Selecione e copie o texto acima.')
                        }
                      }}
                    >
                      Copiar pedido
                    </button>
                    <p>
                      O link de acesso administrativo do Paperclip não aprova a troca de liderança.
                      Depois do ajuste, recarregue esta página.
                    </p>
                  </>
                )}
              </aside>
            )
          )}
          {canPair && (
            <aside>
              <p>
                O servidor oferece um painel Hermes isolado para <b>{org.name}</b>. Grupo
                autorizado: <b>{offer.tenant}</b>.
              </p>
              <p>A autorização é temporária e não confirma a liderança.</p>
              <button type="button" onClick={() => save('pair')}>
                Conectar e salvar grupo sem ativar cartões
              </button>
            </aside>
          )}
          {connected && services?.groups && (
            <div role="status">
              {saved.localGrant && (
                <p>
                  Painel isolado do servidor: {address.origin}. Após uma hora ou interrupção,
                  desligue os cartões, reinicie o complemento e recarregue para confirmar de novo.
                </p>
              )}
              {lookup.state === 'ok'
                ? lookup.names.length
                  ? 'Acesso do servidor confirmado. Grupos disponíveis.'
                  : 'Nenhum grupo autorizado encontrado. Peça ao administrador para conferir os grupos e atualize.'
                : lookup.state === 'failed'
                  ? 'Não consegui ler os grupos. Peça ao administrador para verificar a conexão e as permissões da organização.'
                  : 'Buscando grupos no Hermes…'}
            </div>
          )}
          {!saved.enabled && <DashboardLogin key={id} companyId={id} plugin={plugin} />}
          {!saved.localGrant && !canPair && (
            <details open={available && (!connected || lookup.state === 'failed')}>
              <summary>
                {connected ? 'Ver dados da conexão' : 'Configurar acesso ao painel'}
              </summary>
              <label>
                Endereço do painel Hermes
                <input
                  type="url"
                  placeholder="https://painel.suaempresa.com"
                  autoComplete="off"
                  style={field}
                  value={baseUrl}
                  readOnly={!!route || saved.enabled === true}
                  onChange={(e) => edit({ baseUrl: e.target.value, secret: '', preview: true })}
                />
                <small>
                  Use o endereço do painel acessível ao Paperclip, sem caminhos adicionais. Não use
                  o endereço do agente.
                </small>
              </label>
              {available && (
                <details onToggle={(e) => showAdvanced(e.currentTarget.open)}>
                  <summary>Avançado · conectar com chave salva</summary>
                  <small role="status">{secretNote}</small>
                  <label>
                    Chave de acesso salva no Paperclip
                    <select
                      style={field}
                      value={secret}
                      disabled={saved.enabled === true}
                      onChange={(e) => edit({ secret: e.target.value, preview: true })}
                    >
                      <option value="">Escolha a chave do painel</option>
                      {secret && !secrets.some((s) => s.id === secret) && (
                        <option value={secret}>Chave salva</option>
                      )}
                      {secrets.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <small>
                    Escolha o segredo desta empresa com a chave do painel. Não use sua senha nem a
                    chave do agente.
                  </small>
                </details>
              )}
            </details>
          )}
          {available && (advanced || secret || saved.localGrant) && !canPair && (
            <button
              type="button"
              disabled={
                !valid || lookup.state === 'loading' || (!connected && saved.enabled === true)
              }
              onClick={() => {
                if (connected) {
                  verify(null)
                  bump()
                } else save('connection')
              }}
            >
              {connected ? 'Atualizar grupos' : 'Salvar conexão e buscar grupos'}
            </button>
          )}
        </section>
        {linked && (
          <section style={section}>
            <strong>3. Escolha o grupo de {org.name}</strong>
            <label>
              Grupo no Hermes
              <select
                style={field}
                disabled={!!route || !available || !lookup.names.length}
                value={chosen ? tenant : ''}
                onChange={(e) => edit({ tenant: e.target.value })}
              >
                <option value="">Escolha o grupo de {org.name}</option>
                {lookup.names.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <small>
                {route
                  ? chosen
                    ? 'Grupo já vinculado.'
                    : 'O grupo salvo não está autorizado. Peça ao administrador para revisar o vínculo.'
                  : !linked
                    ? 'Conecte o Hermes para ver os grupos.'
                    : 'Escolha um grupo exclusivo para esta empresa. O grupo filtra cartões, não restringe o acesso.'}
              </small>
            </label>
            {!route && available && (
              <button
                type="button"
                disabled={
                  !linked ||
                  !chosen ||
                  saved.enabled ||
                  !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(tenant)
                }
                onClick={() => save('group')}
              >
                Salvar grupo sem ativar cartões
              </button>
            )}
            {prepared && !ready && (
              <aside role="status">
                <b>Aguardando verificação da liderança</b>
                <p>
                  O servidor confirmou o acesso ao grupo. Peça ao administrador para iniciar a
                  verificação da liderança e recarregue. O login não concede essa autorização.
                </p>
                {!saved.enabled && <p>Os cartões continuam desligados.</p>}
              </aside>
            )}
            {ready &&
              saved.localGrant &&
              !saved.enabled &&
              saved.switchGateway &&
              saved.switchKey && (
                <SwitchStep key={'migration' + key} plugin={plugin} companyId={id} />
              )}
            {ready && (
              <LeadershipStep
                key={key}
                companyId={id}
                plugin={plugin}
                api={api}
                saveApproval={async (digest) => {
                  if (
                    !/^[a-f0-9]{64}$/.test(digest) ||
                    saved.enabled ||
                    JSON.stringify(await config()) !== JSON.stringify(saved)
                  )
                    throw Error()
                  await api(`${endpoint}/config`, {
                    companyId: id,
                    configJson: { ...saved, linkApproval: digest },
                  })
                  const actual = await config()
                  if (actual.linkApproval !== digest) throw Error()
                  edit({ saved: actual })
                }}
                disabled={!ready || busy}
                onVerified={(ok) => verify(ok ? key : null)}
              />
            )}
          </section>
        )}
        {(canActivate || saved.enabled) && (
          <section style={section}>
            <strong>5. Como acompanhar as tarefas?</strong>
            {!canActivate && <p>Você pode desligar os cartões mesmo sem verificar a liderança.</p>}
            {modes.map(([value, title, detail]) => (
              <label key={value}>
                <input
                  type="radio"
                  name="direction"
                  disabled={value !== 'off' && !canActivate}
                  checked={mode === value}
                  onChange={() => edit({ mode: value, preview: true })}
                />{' '}
                <b>{title}</b>
                <small style={{ display: 'block', marginLeft: 22 }}>{detail}</small>
              </label>
            ))}
            {canActivate && enabled && (
              <>
                <label>
                  <input
                    type="checkbox"
                    checked={preview}
                    onChange={(e) => edit({ preview: e.target.checked })}
                  />{' '}
                  Testar sem gravar cartões
                </label>
                {!preview && (
                  <label>
                    <input
                      type="checkbox"
                      checked={ack}
                      onChange={(e) => set({ ...form, ack: e.target.checked })}
                    />{' '}
                    Confirmo o uso de um quadro exclusivo, sem execução automática, e autorizo a
                    gravação {mode === 'bidirectional' ? 'nos dois sistemas' : 'no Hermes'}.
                  </label>
                )}
              </>
            )}
          </section>
        )}
        {(saved.enabled || (enabled && canActivate)) && (
          <button
            type="button"
            onClick={() => {
              if (canSave) save('cards')
            }}
            disabled={busy || !canSave}
            style={{
              ...field,
              background: 'var(--foreground,CanvasText)',
              color: 'var(--background,Canvas)',
              opacity: canSave ? 1 : 0.5,
            }}
          >
            {!enabled
              ? 'Salvar com cartões desligados'
              : preview
                ? 'Salvar em modo de teste'
                : 'Ativar sincronização'}{' '}
            · {org.name}
          </button>
        )}
      </fieldset>
      <p role="status">{message}</p>
    </form>
  )
}

export function ClipspanPage({ context = {} }) {
  const returning = React.useRef(null)
  const [orgs, show] = React.useState([]),
    [id, choose] = React.useState(''),
    [plugin, bind] = React.useState(''),
    [note, say] = React.useState('Carregando organizações…')
  React.useEffect(() => {
    let active = true
    bind('')
    returning.current ??= takeReturn()
    Promise.all([api('companies?scope=accessible'), api('plugins/ui-contributions')])
      .then(([companies, plugins]) => {
        if (!active) return
        const key = plugins.find((x) => x.pluginKey === 'clipspan')?.pluginId
        if (!key || !Array.isArray(companies)) throw Error('unavailable')
        if (!companies.length) {
          say('Nenhuma organização disponível. Peça acesso à sua organização no Paperclip.')
          return
        }
        show(companies)
        choose(
          companies.find((c) => c.id === returning.current?.companyId)?.id ??
            companies.find((c) => c.id === context.companyId)?.id ??
            (companies.length === 1 ? companies[0].id : ''),
        )
        bind(key)
      })
      .catch((error) => {
        if (active)
          say(
            error.message === '401'
              ? 'Entre novamente no Paperclip para consultar suas organizações.'
              : error.message === '403'
                ? 'Peça acesso ao plugin no Paperclip.'
                : 'Não foi possível abrir o Clipspan. Confira a sessão e o acesso ao plugin.',
          )
      })
    return () => {
      active = false
    }
  }, [context.companyId])
  return (
    <main
      style={{
        maxWidth: 720,
        margin: 'auto',
        padding: '24px 20px',
        lineHeight: 1.55,
        fontSize: 14,
      }}
    >
      <h1>Clipspan</h1>
      <p>
        Conecte uma empresa por vez. Antes de ativar os cartões, confirme qual perfil do Hermes
        receberá as tarefas.
      </p>
      {plugin ? (
        <>
          <label>
            <strong>1. Qual organização do Paperclip?</strong>
            <select value={id} style={field} onChange={(e) => choose(e.target.value)}>
              {!id && <option value="">Escolha uma organização</option>}
              {orgs.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                  {org.issuePrefix ? ` · ${org.issuePrefix}` : ''}
                </option>
              ))}
            </select>
          </label>
          <p>Para configurar outra empresa, salve as alterações e troque a seleção.</p>
          {id && <Organization key={id} org={orgs.find((c) => c.id === id)} plugin={plugin} returning={returning} />}
        </>
      ) : (
        <div role="status">
          {note} {note !== 'Carregando organizações…' && <a href="/">Voltar ao Paperclip</a>}
        </div>
      )}
      <button type="button" onClick={() => window.location.reload()}>
        Recarregar configuração
      </button>
    </main>
  )
}
