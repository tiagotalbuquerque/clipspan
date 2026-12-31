import React from 'react'

async function api(path, body) {
  const res = await fetch('/api/' + path, {
    credentials: 'same-origin',
    redirect: 'error',
    method: body ? 'POST' : 'GET',
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!res.ok) throw Error(String(res.status))
  return res.json()
}
const modes = [
  ['off', 'Desligada', 'Nenhuma sincronização. Os cartões anteriores ficam no Hermes.'],
  ['observe', 'Acompanhar', 'Paperclip → Hermes. Edições locais não voltam e podem ser substituídas.'],
  [
    'bidirectional',
    'Bidirecional',
    'Paperclip ↔ Hermes. Novas tarefas e edições compatíveis podem alterar esta organização.',
  ],
]
const field = {
  display: 'block',
  marginTop: 6,
  padding: 9,
  borderRadius: 6,
  border: '1px solid #8888',
  width: '100%',
  background: 'var(--background, Canvas)',
  color: 'inherit',
}
const block = { padding: '18px 0', borderTop: '1px solid #8885' }
const validEndpoint = (value) => {
  try {
    const u = new URL(value)
    return (
      !u.search &&
      !u.hash &&
      !u.username &&
      !u.password &&
      (u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)))
    )
  } catch {
    return false
  }
}

function Organization({ org, plugin }) {
  const [data, set] = React.useState(null),
    [message, notify] = React.useState('Carregando…'),
    [busy, lock] = React.useState(false)
  const path = `plugins/${encodeURIComponent(plugin)}/config`,
    id = org.id
  const config = () =>
    api(`${path}?companyId=${encodeURIComponent(id)}`).then((x) => x?.configJson ?? {})
  React.useEffect(() => {
    let active = true
    Promise.all([
      config(),
      api(`companies/${id}/secrets`),
      api(`companies/${id}/agents`).catch(() => []),
    ])
      .then(([saved, secrets, agents]) => {
        if (!active) return
        const route = saved.companies?.find((x) => x.companyId === id)
        set({
          saved,
          secrets,
          agents: agents.filter(
            (x) => x.adapterType === 'hermes_gateway' && !['terminated', 'rejected'].includes(x.status),
          ),
          mode: saved.enabled && route ? (route.mode ?? 'observe') : 'off',
          tenant: route?.tenant ?? org.issuePrefix?.toLowerCase() ?? '',
          baseUrl: saved.baseUrl ?? '',
          secret: saved.token?.secretId ?? '',
          preview: saved.dryRun !== false,
          ack: false,
        })
        notify('')
      })
      .catch(() => {
        if (active)
          notify(
            'Não foi possível ler a configuração. Verifique o acesso administrativo e os segredos da organização.',
          )
      })
    return () => {
      active = false
    }
  }, [id, plugin])
  if (!data) return <p role="status">{message}</p>
  const { saved, secrets, agents, mode, tenant, baseUrl, secret, preview, ack } = data
  const edit = (patch) => {
    set({ ...data, ...patch })
    notify('')
  }
  const on = mode !== 'off',
    route = saved.companies?.find((x) => x.companyId === id)
  async function submit(e) {
    e.preventDefault()
    lock(true)
    notify('Salvando…')
    try {
      if (JSON.stringify(await config()) !== JSON.stringify(saved)) {
        notify('Outra pessoa alterou a configuração. Recarregue antes de salvar.')
        return
      }
      const next = on
        ? {
            enabled: true,
            dryRun: preview,
            baseUrl,
            token:
              secret === saved.token?.secretId
                ? saved.token
                : { type: 'secret_ref', secretId: secret, version: 'latest' },
            companies: [{ companyId: id, tenant, mode }],
          }
        : { ...saved, enabled: false }
      await api(path, { companyId: id, configJson: next })
      const actual = await config()
      if (
        actual.enabled !== on ||
        (on &&
          (!actual.companies?.some(
            (x) => x.companyId === id && x.mode === mode && x.tenant === tenant,
          ) ||
            actual.dryRun !== preview ||
            actual.baseUrl !== baseUrl ||
            actual.token?.secretId !== secret))
      )
        throw Error('readback')
      set({ ...data, saved: actual, ack: false })
      notify(
        !on
          ? 'Sincronização desligada.'
          : preview
            ? 'Prévia salva. Confira os registros do próximo ciclo antes de ativar.'
            : 'Configuração salva. Aguarde o próximo ciclo de sincronização.',
      )
    } catch {
      notify('Não foi possível confirmar a gravação. Recarregue e confira as permissões e o segredo.')
    } finally {
      lock(false)
    }
  }
  return (
    <form onSubmit={submit}>
      <fieldset disabled={busy} style={{ border: 0, padding: 0, minWidth: 0 }}>
        <section style={block}>
          <strong>Chief of Staff no Hermes</strong>
          <p>
            Para comandar a equipe por voz pelo Hermes, conecte o Chief desta organização como agente
            externo via Hermes Gateway. O espelhamento de cartões funciona sem trocar o Chief. Este
            plugin não altera agentes.
          </p>
          <p>
            {agents.length
              ? 'Agentes Hermes Gateway cadastrados: ' +
                agents.map((x) => x.name).join(', ') +
                '. Confira qual deles é o Chief.'
              : 'Não foi possível confirmar um agente Hermes Gateway nesta organização.'}
          </p>
        </section>
        <section style={block}>
          <strong>O que pode voltar para {org.name}?</strong>
          {modes.map(([key, name, note]) => (
            <label key={key} style={{ display: 'block', marginTop: 12, cursor: 'pointer' }}>
              <input
                type="radio"
                name="direction"
                checked={mode === key}
                onChange={() => edit({ mode: key, preview: true, ack: false })}
              />{' '}
              <b>{name}</b>
              <span style={{ display: 'block', marginLeft: 20, opacity: 0.8 }}>{note}</span>
            </label>
          ))}
        </section>
        {on && (
          <section style={{ ...block, display: 'grid', gap: 14 }}>
            <label>
              Nome no filtro de tenant
              <input
                required
                pattern="[a-z0-9][a-z0-9_\-]{0,62}"
                style={field}
                value={tenant}
                readOnly={!!route}
                onChange={(e) => edit({ tenant: e.target.value })}
              />
            </label>
            <label>
              Endereço do Hermes visto pelo servidor
              <input
                required
                type="url"
                placeholder="https://hermes.example.org"
                style={field}
                value={baseUrl}
                readOnly={!!route}
                onChange={(e) => edit({ baseUrl: e.target.value })}
              />
            </label>
            <label>
              Segredo da organização · token do painel Hermes
              <select
                required
                style={field}
                value={secret}
                onChange={(e) => edit({ secret: e.target.value, preview: true, ack: false })}
              >
                <option value="">Escolha um segredo existente</option>
                {secrets.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
            <small>
              Crie o segredo em Configurações → Segredos. Use somente um painel confiável. Quem acessa o
              quadro Paperclip pode ver todos os tenants. O filtro não separa permissões.
            </small>
            <label>
              <input
                type="checkbox"
                checked={preview}
                onChange={(e) => edit({ preview: e.target.checked, ack: false })}
              />{' '}
              Simular sem gravar tarefas
            </label>
            {!preview && (
              <label>
                <input
                  required
                  type="checkbox"
                  checked={ack}
                  onChange={(e) => edit({ ack: e.target.checked })}
                />{' '}
                Confirmo o quadro exclusivo Paperclip, sem execução automática no Hermes
                {mode === 'bidirectional' ? ' e autorizo gravações nesta organização' : ''}.
              </label>
            )}
          </section>
        )}
        <button
          type="submit"
          disabled={
            busy || (on && (!validEndpoint(baseUrl) || !secret || !tenant || (!preview && !ack)))
          }
          style={{
            ...field,
            width: 'auto',
            background: 'var(--foreground,CanvasText)',
            color: 'var(--background,Canvas)',
            padding: '9px 18px',
            cursor: 'pointer',
            opacity: busy ? 0.5 : 1,
          }}
        >
          Salvar · {org.name}
        </button>
      </fieldset>
      <p role="status">{message}</p>
    </form>
  )
}
export function ClipspanPage({ context = {} }) {
  const [list, set] = React.useState([]),
    [id, choose] = React.useState(''),
    [plugin, bind] = React.useState(''),
    [note, say] = React.useState('Carregando organizações…')
  React.useEffect(() => {
    let active = true
    Promise.all([api('companies?scope=accessible'), api('plugins/ui-contributions')])
      .then(([orgs, plugins]) => {
        if (!active) return
        const key = plugins.find((x) => x.pluginKey === 'clipspan')?.pluginId
        if (!key || !orgs.length) throw Error('missing')
        set(orgs)
        choose(orgs.find((x) => x.id === context.companyId)?.id ?? orgs[0].id)
        bind(key)
      })
      .catch(() => {
        if (active) say('Não foi possível abrir o Clipspan. Verifique a sessão e o acesso ao plugin.')
      })
    return () => {
      active = false
    }
  }, [context.companyId])
  return (
    <main
      style={{ maxWidth: 720, margin: 'auto', padding: '24px 20px', lineHeight: 1.55, fontSize: 14 }}
    >
      <h1 style={{ fontSize: 26, fontWeight: 650 }}>Clipspan</h1>
      <p>
        Um quadro Paperclip no Hermes. Escolha e salve cada organização separadamente. As demais
        continuam como estão.
      </p>
      {plugin ? (
        <>
          <label style={{ display: 'block', margin: '18px 0' }}>
            Organização
            <select value={id} style={field} onChange={(e) => choose(e.target.value)}>
              {list.map((c) => (
                <option value={c.id} key={c.id}>
                  {c.name} · {c.issuePrefix}
                </option>
              ))}
            </select>
          </label>
          <Organization key={id} org={list.find((c) => c.id === id)} plugin={plugin} />
        </>
      ) : (
        note
      )}
    </main>
  )
}
