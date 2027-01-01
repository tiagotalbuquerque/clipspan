import { clearInherited, splitSource } from './source.js'
// Runs only in the Paperclip origin. No session material in bridge payloads.
function check(ok) {
  if (!ok) throw Error('Revisão inválida. Confira o histórico e os dois arquivos antes de repetir.')
}
async function api(path, body, method = body ? 'POST' : 'GET') {
  const res = await fetch('/api/' + path, {
    method,
    credentials: 'same-origin',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(25000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  check(res.ok)
  return res.json()
}
const json = (x) => JSON.stringify(x)
const uuid = (x) => typeof x === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x)
export async function createSwitchProfile(plugin, companyId, profile, confirm) {
  check(confirm === true && !['default', 'hermes'].includes(profile))
  return prepare(plugin, companyId, profile, true)
}
export function reviewSwitch(plugin, companyId, profile) {
  return prepare(plugin, companyId, profile, false)
}
async function prepare(plugin, companyId, profile, creating) {
  check(uuid(companyId) && /^[a-z][a-z0-9_-]{0,62}$/.test(profile))
  async function operator() {
    const session = await api('auth/get-session')
    check(session.user?.id && (await api('cli-auth/me')).isInstanceAdmin === true)
    return session.user.id
  }
  const user = await operator()
  const leaders = (await api(`companies/${companyId}/agents`)).filter(
    (a) => a.role === 'ceo' && !['terminated', 'rejected'].includes(a.status),
  )
  check(leaders.length === 1 && uuid(leaders[0].id) && leaders[0].companyId === companyId)
  const source = leaders[0].id,
    path = 'agents/' + source
  async function read() {
    const a = await api(path + '/configuration'),
      b = await api(path + '/instructions-bundle'),
      f = await api(path + '/instructions-bundle/file?path=AGENTS.md'),
      history = await api(path + '/config-revisions')
    check(
      a.companyId === companyId &&
        a.id === source &&
        a.role === 'ceo' &&
        a.status === 'idle' &&
        a.configurationRevision &&
        b.companyId === companyId &&
        b.agentId === source &&
        f.path === 'AGENTS.md' &&
        f.isEntryFile &&
        f.revision &&
        typeof f.content === 'string' &&
        history.every((r) => r.agentId === source && r.companyId === companyId),
    )
    return {
      type: a.adapterType,
      config: a.adapterConfig,
      revision: a.configurationRevision,
      identity: json([
        a.name,
        a.role,
        a.reportsTo,
        a.permissions,
        a.runtimeConfig,
        a.budgetMonthlyCents,
        a.defaultEnvironmentId,
      ]),
      content: f.content,
      file: json([f.contentHash, f.revision, b.files]),
      history: history.map((r) => [r.id, r.createdByUserId]),
    }
  }
  let before = await read()
  check(before.history.length)
  async function exclusive() {
    // Never send another company's roster to the bridge. Fail closed on incomplete access.
    const companies = await api('companies?scope=accessible')
    check(companies.some((c) => c.id === companyId))
    for (const c of companies) {
      check(uuid(c.id))
      const roster = await api(`companies/${c.id}/agents`)
      for (const a of roster) {
        check(a.companyId === c.id)
        if (a.id === source || a.adapterType !== 'hermes_gateway') continue
        check(
          decodeURIComponent(new URL(a.adapterConfig.apiBaseUrl).pathname).replace(/\/+$/, '') !==
            '/p/' + profile,
        )
      }
    }
  }
  await exclusive()
  const revisionOf = a => json([a.revision,a.file,a.history[0]])
  let revision = revisionOf(before)
  let ticket,
    after,
    stage = 'preview'
  async function step(op, extra = {}) {
    check((await operator()) === user)
    const { data } = await api(`plugins/${encodeURIComponent(plugin)}/bridge/action`, {
      companyId,
      key: 'leadership',
      params: { op: 'switch:' + op, companyId, user, source, profile, revision, ticket, ...extra },
    })
    check(data && !data.error)
    return data
  }
  if (creating) {
    const result = await step('create', { confirm: true, content: before.content })
    check(result.created === profile)
    return result.created
  }
  const recovering = before.type === 'hermes_gateway'
  const plan = recovering ? await step('recover') : await step('preview', { content: before.content })
  if (recovering) {
    after = before
    stage = 'applied'
    revision = plan.revision
    before = {...before,type:plan.sourceType,config:plan.sourceConfig}
  }
  const { settings } = splitSource(before.type, before.config)
  ticket = plan.ticket
  check(uuid(ticket))
  function preserved(next, last) {
    check(
      next.identity === before.identity &&
        next.file === before.file &&
        next.content === before.content &&
        next.history[0]?.[1] === user &&
        json(next.history.slice(1)) === json(last.history),
    )
  }
  async function change(expected, adapterType, adapterConfig) {
    if (adapterType === 'hermes_gateway') await exclusive()
    check(json(await read()) === json(expected) && (await operator()) === user)
    if (adapterType === 'hermes_gateway') check(Date.now() < plan.expires)
    await api(
      path,
      { adapterType, adapterConfig, expectedConfigurationRevision: expected.revision },
      'PATCH',
    )
    const next = await read()
    preserved(next, expected)
    check(next.type === adapterType)
    return next
  }
  async function undo(confirm) {
    check(confirm === true && stage === 'applied')
    stage = 'checking'
    try {
      check(json(await read()) === json(after))
      check((await step('undo', { confirm })).undoing)
    } catch (error) {
      stage = 'applied'
      throw error
    }
    stage = 'undoing'
    const back = await change(after, before.type, settings)
    check(json(back.config) === json(before.config))
    check((await step('restore')).restored)
    stage = 'restored'
    return true
  }
  return {
    profile,
    source,
    name: leaders[0].name,
    sourceType: before.type,
    gateway: plan.gateway,
    preview: before.content,
    applied: recovering,
    expires: plan.expires,
    async cancel() {
      check(stage === 'preview')
      stage = 'cancelled'
      return (await step('cancel')).cancelled
    },
    async approve(confirm) {
      check(confirm === true && stage === 'preview' && Date.now() < plan.expires)
      stage = 'saving'
      check(json(await read()) === json(before))
      check((await step('approve', { confirm })).reserved)
      try {
        after = await change(before, 'hermes_gateway', {
          ...clearInherited(settings),
          apiKey: plan.apiKey,
          apiBaseUrl: plan.gateway,
        })
        check(
          after.config.apiBaseUrl === plan.gateway &&
            after.config.apiKey?.secretId === plan.apiKey.secretId &&
            after.config.apiKey.version === plan.apiKey.version,
        )
        stage = 'applied'
        await exclusive()
        check((await step('finish',{afterRevision:revisionOf(after)})).applied)
        check(json(await read()) === json(after))
        return true
      } catch (error) {
        // Never compensate an unknown write or overwrite a subsequent revision.
        if (stage === 'applied') await undo(true)
        else if (json(await read()) === json(before)) await step('restore')
        throw error
      }
    },
    undo,
  }
}
