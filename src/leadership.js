import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { mergeSoul } from './instructions.js'
import { profileClient } from './profile-client.js'
import { dashboardAddress } from './dashboard.js'

const uuid = (x) => typeof x === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x)
const named = (x) =>
  typeof x === 'string' && /^[a-z][a-z0-9_-]{0,62}$/.test(x) && !['default', 'hermes'].includes(x)
const hash = (s) => createHash('sha256').update(s).digest('hex')
class Refusal extends Error {}
function requireThat(ok, message = 'Confira a empresa, o perfil e a autorização do conselho.') {
  if (!ok) throw new Refusal(message)
}
export function connection(config, companyId) {
  const rows = config?.companies?.filter((c) => c.companyId === companyId)
  const base = dashboardAddress(config?.baseUrl)
  requireThat(
    rows?.length === 1 &&
      /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(rows[0].tenant ?? '') &&
      base.href &&
      base.href === base.origin + '/' &&
      (config.localGrant !== undefined
        ? !config.token &&
          uuid(config.localGrant) &&
          config.authorizedGroups?.length === 1 &&
          config.authorizedGroups[0] === rows[0].tenant
        : config.token?.type === 'secret_ref' && uuid(config.token.secretId)),
    'Salve a conexão administrativa e o tenant desta empresa antes de continuar.',
  )
  return {
    companyId,
    tenant: rows[0].tenant,
    origin: base.origin,
    connectionId: hash(
      config.localGrant
        ? 'local:' + config.localGrant
        : JSON.stringify([config.token.secretId, config.token.version]),
    ),
  }
}
function mapped(gateway) {
  const url = dashboardAddress(gateway)
  const match = url.href && new URL(url.href).pathname.match(/^\/p\/([^/]+)\/?$/)
  requireThat(
    match && named(match[1]),
    'Configure no gateway a rota /p/nome para um perfil não padrão.',
  )
  return match[1]
}
export async function leader(ctx, companyId) {
  const seen = new Set(),
    leaders = []
  for (;;) {
    const page = await ctx.agents.list({ companyId, limit: 100, offset: seen.size })
    requireThat(Array.isArray(page) && page.length <= 100)
    if (!page.length) break
    for (const a of page) {
      requireThat(a.companyId === companyId && uuid(a.id) && !seen.has(a.id) && seen.size < 10000)
      seen.add(a.id)
      if (a.role === 'ceo' && !['terminated', 'rejected'].includes(a.status)) leaders.push(a)
    }
  }
  const a = leaders[0]
  requireThat(
    leaders.length === 1 && a.adapterType && ['idle', 'active', 'running'].includes(a.status),
    'Peça ao conselho que confirme uma única liderança ativa com papel ceo.',
  )
  return {
    source: a.id,
    adapter: a.adapterType,
    linked: a.adapterType === 'hermes_gateway' ? mapped(a.adapterConfig?.apiBaseUrl) : null,
    gateway: a.adapterType === 'hermes_gateway' ? a.adapterConfig.apiBaseUrl : null,
  }
}
async function probe(client, scope) {
  requireThat(
    typeof client?.probe === 'function',
    'Instale o verificador do gateway e de atribuições.',
  )
  const p = await client.probe(scope)
  requireThat(
    p?.companyId === scope.companyId &&
      p.tenant === scope.tenant &&
      p.profile === scope.profile &&
      p.gateway === scope.gateway &&
      p.agentId === scope.target &&
      p.ready === true &&
      p.assignable === true,
    'Teste a rota do perfil e a permissão de receber atribuições nesta empresa.',
  )
  return p.revision
}
const stateKey = (scopeId) => ({
  scopeKind: 'company',
  scopeId,
  namespace: 'leadership',
  stateKey: 'verified-v1',
})
const same = isDeepStrictEqual

// Bind only after a tenant-aware authority has reserved the exact new name.
export async function createIsolatedProfile(ctx, base, profile) {
  const cfg = await ctx.config.get(base.companyId)
  requireThat(named(profile) && same(connection(cfg, base.companyId), base))
  requireThat(!cfg.localGrant, 'A conexão de grupo não autoriza criar perfis.')
  const token = await ctx.secrets.resolve(cfg.token, {
    companyId: base.companyId,
    configPath: 'token',
  })
  requireThat(typeof token === 'string' && token && !/\s/.test(token))
  const response = await fetch(base.origin + '/api/profiles', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(70000),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: profile,
      clone_from_default: false,
      clone_all: false,
      clone_channels: false,
      mirror_credentials: false,
      share_auth: false,
      no_skills: true,
    }),
  })
  requireThat(response.ok, 'Confira se o nome já existe ou se o painel permite criar perfis.')
  const { name, ok } = await response.json()
  requireThat(name === profile && ok === true)
  return { name, ok }
}

export async function readLeadershipFile(get, { source, companyId }) {
  requireThat(uuid(source) && uuid(companyId))
  const path = `/api/agents/${source}/instructions-bundle`
  const bundle = await get(path)
  requireThat(
    bundle?.companyId === companyId &&
      bundle.agentId === source &&
      bundle.files?.some((f) => f.path === 'AGENTS.md'),
  )
  const file = await get(path + '/file?path=AGENTS.md')
  requireThat(file.path === 'AGENTS.md' && typeof file.content === 'string')
  return { companyId, agentId: source, path: file.path, content: file.content }
}

// Returning the guard keeps secrets and verification out of browser-controlled settings.
export function registerLeadership(ctx, deps = {}) {
  const tickets = new Map(),
    choices = new Map(),
    busy = new Set()
  async function verify(receipt, base, client) {
    requireThat(
      receipt?.verified === true &&
        receipt.explicitChoice === true &&
        named(receipt.profile) &&
        uuid(receipt.target) &&
        same(receipt.base, base),
    )
    const current = await leader(ctx, base.companyId)
    requireThat(
      current.source === receipt.target &&
        current.linked === receipt.profile &&
        current.gateway === receipt.gateway,
      'A liderança mudou. Confira o vínculo no Paperclip e refaça a verificação.',
    )
    requireThat(
      (await client.authorize({
        ...base,
        ...current,
        profile: receipt.profile,
        op: 'sync',
        transition: receipt.transition,
      })) === true,
    )
    const revision = await probe(client, {
      ...base,
      target: receipt.target,
      profile: receipt.profile,
      gateway: receipt.gateway,
      phase: 'live',
    })
    if (receipt.approval || client.requireAdminSave) {
      const cfg = await ctx.config.get(base.companyId)
      requireThat(
        receipt.approval &&
          receipt.approval === cfg.linkApproval &&
          revision &&
          revision === receipt.revision,
        'Refaça a autorização do vínculo.',
      )
    }
  }
  async function act(params, context) {
    const { companyId, actor } = context
    const { op, profile, ticket, confirm } = params
    requireThat(
      uuid(companyId) &&
        params.companyId === companyId &&
        actor?.type === 'user' &&
        actor.companyId === companyId &&
        actor.userId,
    )
    const session = JSON.stringify([companyId, actor.userId])
    if (typeof op === 'string' && op.startsWith('switch:') && deps.switchAgent) {
      tickets.delete(session)
      choices.delete(session)
      const base = connection(await ctx.config.get(companyId), companyId)
      await deps.open({ context, base })
      return deps.switchAgent(params, context, stateKey(companyId))
    }
    const prior = tickets.get(session)
    if (op === 'confirm' && prior?.ticket === ticket) tickets.delete(session)
    if (op === 'cancel') {
      choices.delete(session)
      const prior = tickets.get(session)
      if (!ticket || prior?.ticket === ticket) tickets.delete(session)
      return { cancelled: true }
    }
    const picking = ['inspect', 'existing', 'new'].includes(op)
    requireThat(picking || (['create', 'preview', 'confirm'].includes(op) && named(profile)))
    if (picking) {
      tickets.delete(session)
      choices.delete(session)
    }
    const cfg = await ctx.config.get(companyId),
      base = connection(cfg, companyId)
    const current = await leader(ctx, companyId)
    const scope = { ...base, ...current, profile: picking ? current.linked : profile, op }
    requireThat(!current.linked || current.linked === scope.profile)
    requireThat(
      typeof deps.open === 'function',
      'Peça ao administrador para conectar o serviço autorizado do conselho e do gateway. O login no Hermes não concede essa permissão.',
    )
    const client = await deps.open({ context, base })
    requireThat(
      current.linked || !client.requireAdminSave,
      'Este pareamento só valida um vínculo existente. A migração exige aprovação específica e troca segura no Paperclip.',
    )
    requireThat(
      op !== 'new' || (!current.linked && typeof client.create === 'function' && !cfg.localGrant),
      'Esta conexão não permite criar um perfil ou substituir o vínculo atual.',
    )
    requireThat(
      (await client?.authorize?.(scope)) === true,
      'Solicite autorização do conselho para esta empresa e este perfil.',
    )
    if (op === 'inspect') return { source: current.source }
    const route = { ...base, ...current }
    if (picking) {
      let profiles
      if (op === 'existing') {
        if (current.linked) profiles = [current.linked]
        else if (client.profiles) {
          const names = await client.profiles(scope)
          requireThat(Array.isArray(names) && names.length <= 100)
          profiles = []
          for (const name of new Set(names)) {
            if (
              named(name) &&
              (await client.authorize({ ...scope, profile: name, op: 'preview' })) === true
            )
              profiles.push(name)
          }
        }
      }
      requireThat(same(cfg, await ctx.config.get(companyId)))
      choices.set(session, { route, op, profiles, expires: Date.now() + 300000 })
      return { source: current.source, profiles }
    }
    if (op !== 'confirm') {
      const choice = choices.get(session)
      requireThat(
        choice?.expires > Date.now() &&
          same(choice.route, route) &&
          choice.op === (op === 'create' ? 'new' : 'existing') &&
          (!choice.profiles || choice.profiles.includes(profile)),
        'Escolha novamente como vincular o perfil.',
      )
    }
    if (op === 'create') {
      requireThat(
        !current.linked && confirm === true && typeof client.create === 'function',
        'Autorize a criação isolada ou crie o perfil no painel Hermes e escolha “Existente”.',
      )
      const creation = {
        ...stateKey(companyId),
        stateKey: 'create-' + hash(JSON.stringify([base.origin, profile])),
      }
      requireThat(
        !cfg.enabled &&
          !cfg.localGrant &&
          !(await ctx.state.get(creation)) &&
          !(await ctx.state.get(stateKey(companyId)))?.pending,
        'Confira no Hermes se o perfil já foi criado. Não repetiremos uma tentativa incerta.',
      )
      choices.delete(session)
      await ctx.state.set(creation, { attempted: true })
      requireThat(
        same(cfg, await ctx.config.get(companyId)) && (await client.authorize(scope)) === true,
      )
      try {
        const created = await client.create(scope)
        requireThat(created?.name === profile && created.ok === true)
      } catch {
        throw new Refusal(
          'Criação não confirmada. Não repita a operação. Confira no Hermes e, se o perfil existir, escolha “Usar perfil existente”.',
        )
      }
      choices.set(session, {
        route,
        op: 'existing',
        profiles: [profile],
        expires: Date.now() + 300000,
      })
      return { created: profile }
    }
    const key = stateKey(companyId)
    const previous = await ctx.state.get(key)
    if (previous?.pending === true) {
      requireThat(
        same(previous.base, base) &&
          previous.profile === profile &&
          (await client.reconciled?.({ ...scope, attempt: previous.attempt })) === true,
        'Peça ao conselho que reconcilie a tentativa anterior, inclusive o histórico e as instruções.',
      )
    }
    const identity = { ...base, ...current, profile, user: actor.userId }
    if (op === 'confirm') {
      requireThat(
        confirm === true &&
          prior &&
          prior.ticket === ticket &&
          prior.expires > Date.now() &&
          same(prior.identity, identity),
        'Refaça a prévia e confirme com a mesma conta.',
      )
      choices.delete(session)
    }
    let plan = { kind: 'linked', target: current.source, gateway: current.gateway },
      preview,
      expectedSoul,
      nextSoul
    if (!current.linked) {
      requireThat(
        !cfg.enabled &&
          typeof client.authorizeTransition === 'function' &&
          typeof client.instructions === 'function' &&
          typeof client.plan === 'function' &&
          typeof client.transition === 'function',
        'Conecte o leitor de AGENTS.md e habilite a troca segura ou uma sucessão já aprovada pelo conselho.',
      )
      const file = await client.instructions(scope)
      requireThat(
        file?.companyId === companyId &&
          file.agentId === current.source &&
          file.path === 'AGENTS.md' &&
          typeof file.content === 'string',
        'Confira AGENTS.md na liderança de origem.',
      )
      preview = file.content.replace(/\r\n?/g, '\n')
      requireThat(
        !/(?:-----BEGIN .*PRIVATE KEY|\bBearer\s+\S+|\b(?:password|token|api[_-]?key|secret)\s*[:=]\s*\S+)/i.test(
          preview,
        ),
        'Remova credenciais de AGENTS.md antes de continuar.',
      )
      const { kind, target, gateway, revision, approved, switchUnavailable } =
        await client.plan(scope)
      requireThat(
        uuid(target) &&
          mapped(gateway) === profile &&
          typeof revision === 'string' &&
          revision &&
          ((kind === 'switch' && target === current.source) ||
            (kind === 'handoff' &&
              target !== current.source &&
              approved === true &&
              switchUnavailable === true)),
        'Exija troca preservando o histórico ou sucessão aprovada para outro agente da empresa.',
      )
      if (kind === 'handoff') {
        const candidate = await ctx.agents.get(target, companyId)
        requireThat(
          candidate?.companyId === companyId &&
            candidate.id === target &&
            candidate.adapterType === 'hermes_gateway' &&
            candidate.adapterConfig?.apiBaseUrl === gateway &&
            ['idle', 'active'].includes(candidate.status),
          'Confira o sucessor aprovado, o gateway e o estado do agente nesta empresa.',
        )
      }
      plan = { kind, target, gateway, revision }
      const dashboard = await (deps.profileClient ?? profileClient)(ctx, context, cfg, profile)
      expectedSoul = await dashboard.readSoul()
      nextSoul = mergeSoul(
        expectedSoul,
        { companyId, source: current.source, target, profile, digest: hash(preview) },
        preview,
      )
    }
    const request = { ...scope, ...plan }
    const revision = await probe(client, { ...request, phase: 'preflight' })
    const digest = hash(JSON.stringify([plan, expectedSoul, nextSoul, revision]))
    if (op === 'preview') {
      const entry = { ticket: randomUUID(), expires: Date.now() + 300000, identity, digest }
      if (client.requireAdminSave) {
        requireThat(
          current.linked && revision && cfg.enabled !== true,
          'Desligue os cartões antes de autorizar o vínculo.',
        )
        entry.approval = hash(JSON.stringify(['clipspan:link:v1', entry]))
        entry.expected = { ...cfg, linkApproval: entry.approval }
      }
      if (!current.linked)
        await client.review?.({
          ...request,
          ticket: entry.ticket,
          expires: entry.expires,
          digest,
          expectedSoul,
          nextSoul,
        })
      requireThat(
        same(cfg, await ctx.config.get(companyId)) && (await client.authorize(scope)) === true,
      )
      tickets.set(session, entry)
      return {
        ticket: entry.ticket,
        ...(entry.approval ? { approval: entry.approval } : {}),
        preview,
        profile,
        kind: plan.kind,
        target: plan.target,
        source: current.source,
      }
    }
    requireThat(
      prior.digest === digest &&
        (!client.requireAdminSave || (prior.approval && same(cfg, prior.expected))) &&
        same(cfg, await ctx.config.get(companyId)) &&
        same(current, await leader(ctx, companyId)),
      'Os dados mudaram. Revise a nova prévia.',
    )
    const operation = { ...request, ticket, digest, expectedSoul, nextSoul, expires: prior.expires }
    if (!current.linked)
      requireThat(
        (await client.authorizeTransition(operation)) === true,
        'Falta aprovação administrativa específica para esta revisão. Refazer a prévia.',
      )
    requireThat(
      prior.expires > Date.now() &&
        same(previous, await ctx.state.get(key)) &&
        same(cfg, await ctx.config.get(companyId)),
    )
    await ctx.state.set(key, {
      base,
      profile,
      verified: false,
      pending: !current.linked,
      attempt: ticket,
    })
    if (!current.linked) {
      const result = await client.transition(operation)
      requireThat(
        result?.verified === true &&
          result.historyPreserved === true &&
          result.instructionsPreserved === true,
        'Peça ao conselho que confira a transição e o histórico antes de tentar novamente.',
      )
      const dashboard = await (deps.profileClient ?? profileClient)(ctx, context, cfg, profile)
      requireThat(
        (await dashboard.readSoul()) === nextSoul,
        'Confira o bloco gerenciado em SOUL.md. Sincronização bloqueada.',
      )
    }
    const receipt = {
      base,
      verified: true,
      explicitChoice: true,
      profile,
      target: plan.target,
      gateway: plan.gateway,
    }
    if (!current.linked) receipt.transition = { ticket, digest }
    if (client.requireAdminSave) Object.assign(receipt, { approval: prior.approval, revision })
    await verify(receipt, base, client)
    requireThat(same(cfg, await ctx.config.get(companyId)))
    await ctx.state.set(key, receipt)
    return { verified: true }
  }
  ctx.actions.register('leadership', async (params, context) => {
    const id = context?.companyId
    if (busy.has(id)) return { error: 'Aguarde a operação em andamento.' }
    busy.add(id)
    try {
      return await act(params, context)
    } catch (e) {
      return {
        error:
          e instanceof Refusal
            ? e.message
            : 'Confira as permissões, o perfil, os blocos locais e o estado da liderança antes de repetir. Sincronização não confirmada.',
      }
    } finally {
      busy.delete(id)
    }
  })
  return async function leadershipReady({ companyId, tenant, config }) {
    try {
      if (!uuid(companyId) || busy.has(companyId)) return false
      const base = connection(config, companyId)
      if (base.tenant !== tenant || !same(config, await ctx.config.get(companyId))) return false
      const key = stateKey(companyId),
        receipt = await ctx.state.get(key)
      if (receipt?.verified !== true || !same(receipt.base, base)) return false
      await verify(receipt, base, await deps.open({ base, readOnly: true }))
      return (
        !busy.has(companyId) &&
        same(receipt, await ctx.state.get(key)) &&
        same(config, await ctx.config.get(companyId))
      )
    } catch {
      return false
    }
  }
}
