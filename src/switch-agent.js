import { createHash, createHmac, randomUUID } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import { getAgentWorkEligibility } from '@paperclipai/shared'
import { connection, leader } from './leadership.js'
import { mergeSoul } from './instructions.js'
import { pairedRequest } from './local-authority.js'
const hash = (s) => createHash('sha256').update(s).digest('hex')
function check(ok) {
  if (!ok) throw Error('Switch refused')
}
import { clearInherited, splitSource } from './source.js'
export function switchAgent(ctx, home) {
  const plans = new Map()
  const busy = new Set()
  return async (p, context, stateKey) => {
    const id = context.companyId
    check(!busy.has(id))
    busy.add(id)
    try {
      return await run(p, context, stateKey)
    } finally {
      busy.delete(id)
    }
  }
  async function run(p, { companyId, actor }, stateKey) {
    const user = actor.userId,
      cfg = await ctx.config.get(companyId),
      base = connection(cfg, companyId)
    const { switchGateway: gateway, switchKey: apiKey } = cfg
    check(
      cfg.localGrant &&
        cfg.enabled === false &&
        cfg.companies.length === 1 &&
        !cfg.linkApproval &&
        cfg.companies.every((c) => c.mode === 'off') &&
        cfg.authorizedGroups?.includes(base.tenant),
    )
    check(
      apiKey?.type === 'secret_ref' &&
        Number.isSafeInteger(apiKey.version) &&
        apiKey.version > 0 &&
        apiKey.secretId !== cfg.token?.secretId,
    )
    const profile = p.profile
    check(/^[a-z][a-z0-9_-]{0,62}$/.test(profile) && new URL(gateway).pathname === '/p/' + profile)
    const { source: target } = await leader(ctx, companyId)
    const scope = { companyId, target, tenant: base.tenant, origin: base.origin, profile, gateway }
    check(p.user === user && target === p.source)
    const op = p.op.slice(7), state = await ctx.state.get(stateKey)
    const verifying = op === 'recover' || op === 'check'
    const plan = verifying ? state?.rollback : plans.get(companyId)
    if (op === 'cancel') {
      check(plan?.stage === 'preview' && plan.user === user && p.ticket === plan.ticket)
      plans.delete(companyId)
      return { cancelled: true }
    }
    const fresh = op === 'preview' || op === 'create'
    if (fresh) check(!state?.pending && (!plan || plan.stage === 'preview'))
    else
      check(
        plan &&
          (verifying || plan.ticket === p.ticket) &&
          same(scope, plan.scope) &&
          same(cfg, plan.cfg) &&
          user === plan.user,
      )
    const agents = [],
      seen = new Set()
    for (;;) {
      const page = await ctx.agents.list({ companyId, offset: agents.length, limit: 100 })
      check(Array.isArray(page) && page.length <= 100)
      if (!page.length) break
      for (const a of page) {
        check(a.companyId === companyId && a.id && !seen.has(a.id) && seen.size < 10000)
        seen.add(a.id)
        agents.push(a)
        if (a.id !== target) {
          check(!JSON.stringify(a.adapterConfig ?? {}).includes(apiKey.secretId))
          if (a.adapterType === 'hermes_gateway')
            check(
              decodeURIComponent(new URL(a.adapterConfig.apiBaseUrl).pathname).replace(
                /\/+$/,
                '',
              ) !==
                '/p/' + profile,
            )
        }
      }
    }
    const a = agents.find((a) => a.id === target)
    check(
      a?.status === 'idle' &&
        a.lifecycleState === 'ready' &&
        a.role === 'ceo' &&
        a.reportsTo === null &&
        !a.runtimeConfig?.aiConnection,
    )
    const identity = [
      a.id,
      a.companyId,
      a.role,
      a.name,
      a.title,
      a.permissions,
      a.reportsTo,
      a.runtimeConfig,
      a.defaultEnvironmentId,
      a.budgetMonthlyCents,
    ]
    const sourceConfig = fresh ? a.adapterConfig : plan.sourceConfig
    const sourceType = fresh ? a.adapterType : plan.sourceType
    const { paths, settings } = splitSource(sourceType, sourceConfig)
    const destination = { ...paths, ...clearInherited(settings), apiBaseUrl: gateway, apiKey }
    const live = verifying || ['finish', 'undo'].includes(op)
    if (live) {
      const { projectionClass, projectionAllowlistKey, ...ref } = a.adapterConfig.apiKey
      check(
        projectionClass === 'unclassified' && projectionAllowlistKey === null && same(ref, apiKey),
      )
      destination.apiKey = a.adapterConfig.apiKey
    }
    check(
      a.adapterType === (live ? 'hermes_gateway' : sourceType) &&
        same(a.adapterConfig, live ? destination : sourceConfig),
    )
    const candidate = { ...a, adapterConfig: destination, adapterType: 'hermes_gateway' }
    const e = getAgentWorkEligibility({
      agent: candidate,
      agents: agents.map((x) => (x.id === target ? candidate : x)),
    })
    check(e.invokable && e.assignable)
    const ticket = fresh ? randomUUID() : plan.ticket,
      digest = fresh ? hash(p.content) : plan.digest
    if (op === 'create') {
      check(!plan && p.confirm === true && typeof profile === 'string' &&
        !['default', 'hermes'].includes(profile) &&
        same(cfg, await ctx.config.get(companyId)))
      // Only the separately authorized local creator can answer this operation.
      const result = await pairedRequest(home, scope, '/create', { scope, user, digest })
      check(result.created === profile)
      return { created: profile }
    }
    const key = await ctx.secrets.resolve(apiKey, { companyId, configPath: 'switchKey' })
    check(typeof key === 'string' && key.length >= 16)
    async function local(action) {
      const nonce = randomUUID()
      const result = await pairedRequest(home, scope, '/switch', {
        scope,
        user,
        digest,
        ticket,
        nonce,
        op: action,
        ...(action === 'inspect' ? {} : { before: plan.before, next: plan.next }),
      })
      check(result.proof === createHmac('sha256', key).update(nonce).digest('hex'))
      return result
    }
    const { lease, soul } = await local('inspect')
    check(same(cfg, await ctx.config.get(companyId)))
    if (fresh) {
      check(
        typeof p.revision === 'string' &&
          p.revision.length > 10 &&
          typeof p.content === 'string' &&
          !/(?:-----BEGIN .*PRIVATE KEY|\bBearer\s+\S+|\b(?:password|token|api[_-]?key|secret)\s*[:=]\s*\S+)/i.test(
            p.content,
          ),
      )
      const next = mergeSoul(
        soul,
        { companyId, source: target, target, profile, digest },
        p.content,
      )
      const expires = Date.now() + 300000
      plans.set(companyId, {
        scope,
        user,
        cfg,
        ticket,
        digest,
        identity,
        lease,
        before: soul,
        next,
        expires,
        revision: p.revision,
        sourceConfig,
        sourceType,
        stage: 'preview',
      })
      return { ticket, expires, gateway, apiKey }
    }
    if (verifying) {
      check(plan.stage === 'applied' && state.attempt === ticket && !state.pending && soul === plan.next &&
        plan.afterRevision === p.revision && same(plan.identity,JSON.parse(JSON.stringify(identity))) &&
        (await local('verify')).soul === plan.next)
      if (op === 'check') return {verified:true}
      plans.set(companyId,{...plan,lease,identity})
      return {ticket,revision:plan.revision,sourceConfig,sourceType,gateway}
    }
    check(plan.lease === lease && same(plan.identity, identity) && p.revision === plan.revision)
    const mark = async (pending) =>
      ctx.state.set(stateKey, { verified: false, pending, attempt: ticket, profile, base,
        ...(plan.stage === 'applied' ? {rollback:plan} : {}) })
    if (op === 'approve') {
      if (new URL(gateway).origin === 'http://127.0.0.1:18642') {
        check((await pairedRequest(home,scope,'/provider',scope)).ready === true)
      }
      check(
        p.confirm === true &&
          plan.stage === 'preview' &&
          plan.expires > Date.now() &&
          soul === plan.before &&
          !state?.pending,
      )
      plan.stage = 'reserved'
      await mark(true)
      check((await local('reserve')).soul === plan.before)
      return { reserved: true }
    }
    check(state?.attempt === ticket)
    if (op === 'finish') {
      check(
        plan.stage === 'reserved' &&
          state.pending &&
          plan.expires > Date.now() &&
          soul === plan.before,
      )
      check(
        (await local('apply')).soul === plan.next && (await local('inspect')).soul === plan.next,
      )
      plan.stage = 'applied'
      plan.afterRevision = p.afterRevision
      await mark(false)
      return { applied: true }
    }
    if (op === 'undo') {
      check(
        p.confirm === true &&
          ['reserved', 'applied'].includes(plan.stage) &&
          (soul === plan.next || soul === plan.before),
      )
      check((await local('verify')).soul === soul)
      plan.stage = 'undoing'
      await mark(true)
      return { undoing: true }
    }
    if (op === 'restore') {
      check(state.pending && ['reserved', 'undoing'].includes(plan.stage))
      check(
        (await local('restore')).soul === plan.before &&
          (await local('inspect')).soul === plan.before,
      )
      await mark(false)
      plans.delete(companyId)
      return { restored: true }
    }
    throw Error()
  }
}
