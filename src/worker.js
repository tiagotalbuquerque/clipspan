import { definePlugin, runWorker } from '@paperclipai/plugin-sdk'
import { paperclip } from './paperclip.js'
import { registerLeadership } from './leadership.js'
import { localAuthority } from './local-authority.js'
import { switchAgent } from './switch-agent.js'
import { consentAction, confirmGroup } from './consent-action.js'
import { cardConsent, cardLink } from './cards.js'
import { dashboardAddress } from './dashboard.js'
import { groupClient, groupOffer, pluginHome } from './group.js'

const board = 'paperclip'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

// A scheduled invocation carries no company context. Discover configuration,
// not issues, and only accept each company's own opt-in for that company.
async function routes(ctx,configured) {
  const ids = new Set(),
    tenants = new Map(),
    companies = new Map(),
    selected = [],
    reserved = new Map()
  for (;;) {
    const page = await ctx.companies.list({ limit: 100, offset: ids.size })
    if (!Array.isArray(page) || page.length > 100) throw new Error('Invalid companies')
    if (!page.length) break
    for (const { id } of page) {
      if (!uuid.test(id) || ids.has(id) || ids.size >= 10000) throw new Error('Invalid company')
      ids.add(id)
      // Jobs have proactive access only to companies delivered by configChanged.
      if (configured.size && !configured.has(id)) continue
      const config = await ctx.config.get(id)
      for (const route of Array.isArray(config?.companies) ? config.companies : []) {
        if (route?.companyId !== id) continue
        if (!reserved.has(route.tenant)) reserved.set(route.tenant, new Set())
        reserved.get(route.tenant).add(id)
      }
      if (config?.localGrant && config.switchGateway?.startsWith('http://127.0.0.1:18642/p/')) {
        if (config.enabled === false && config.companies?.length===1 && config.companies[0].companyId===id)
          selected.push({companyId:id,tenant:config.companies[0].tenant,mode:'signin',config})
        continue // A sign-in never falls back to a legacy connection.
      }
      if (config?.enabled !== true) continue
      if (!Array.isArray(config.companies)) throw new Error('Invalid mapping')
      const local = new Set()
      for (const { companyId, tenant, mode = 'observe' } of config.companies) {
        if (
          !uuid.test(companyId) ||
          typeof tenant !== 'string' ||
          !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(tenant) ||
          !['off', 'observe', 'bidirectional'].includes(mode) ||
          local.has(companyId) ||
          (tenants.has(tenant) && tenants.get(tenant) !== companyId) ||
          (companies.has(companyId) && companies.get(companyId) !== tenant)
        )
          throw new Error('Invalid mapping')
        local.add(companyId)
        tenants.set(tenant, companyId)
        companies.set(companyId, tenant)
        if (companyId !== id || mode === 'off') continue
        const url = new URL(config.baseUrl)
        if (
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          !(
            url.protocol === 'https:' ||
            (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
          ) ||
          (config.localGrant !== undefined
            ? config.token || !uuid.test(config.localGrant)
            : config.token?.type !== 'secret_ref' || !uuid.test(config.token.secretId))
        )
          throw new Error('Invalid connection')
        selected.push({ companyId, tenant, mode, config })
      }
    }
  }
  return selected.filter(({ tenant }) => reserved.get(tenant)?.size === 1)
}

// Bridge actions cannot access other companies. Only the job can recheck all routes.
function exclusive(cfg, companyId, names) {
  return names.filter(
    (name) => !cfg?.companies?.some((c) => c.companyId !== companyId && c.tenant === name),
  )
}

export function makePlugin(deps) {
  const configured = new Set()
  return definePlugin({
    multiCompanyConfig: true,
    // Config is read live. Preserve the short-lived preview across the admin POST.
    async onConfigChanged(_,context) {
      if(uuid.test(context?.companyId)) configured.add(context.companyId)
    },
    async setup(ctx) {
      const local = localAuthority(ctx, deps?.pairHome)
      const home = deps?.pairHome ?? pluginHome
      function requireOperator(params, { actor, companyId }) {
        if (
          actor?.type !== 'user' ||
          !actor.userId ||
          actor.companyId !== companyId ||
          params.companyId !== companyId ||
          !uuid.test(companyId)
        )
          throw Error('Not authorized')
      }
      const change = switchAgent(ctx,home)
      const cards = cardConsent(ctx,cardLink(ctx,home,change))
      const signin = consentAction(ctx, home, requireOperator)
      ctx.actions.register('hermes-signin', (params,context)=>cards.exclusive(context.companyId,async()=>{
        const result=await signin(params,context)
        if (['exchange','revoke'].includes(params.op)) await cards.off(context.companyId)
        return result
      }))
      ctx.actions.register('hermes-cards',async(params,context)=>{
        requireOperator(params,context)
        const record=await ctx.state.get({scopeKind:'company',scopeId:context.companyId,namespace:'leadership',stateKey:'consent-v1'})
        if (record?.scope?.operator!==context.actor.userId) throw Error('Not authorized')
        return cards.action(params,context)
      })
      ctx.actions.register('setup-status', async (params, context) => {
        requireOperator(params, context)
        // Presence is not approval. Never resolve credentials just to render setup.
        const cfg = await ctx.config.get(context.companyId)
        const offer =
          !cfg?.token && !cfg?.enabled && (!cfg?.baseUrl || cfg.localGrant)
            ? await groupOffer(home, context.companyId).catch(() => null)
            : null
        return {
          ...((!cfg?.localGrant || cfg?.switchGateway?.startsWith('http://127.0.0.1:18642/p/')) &&
            await local.available('signin') ? {signIn:true} : {}),
          ...(offer &&
          !deps?.authorizedGroups &&
          (cfg?.authorizedGroups === undefined ||
            (Array.isArray(cfg.authorizedGroups) && cfg.authorizedGroups.includes(offer.tenant))) &&
          exclusive(cfg, context.companyId, [offer.tenant]).length
            ? { offer }
            : {}),
          leadership:
            typeof deps?.leadership?.open === 'function' ||
            (await local.available(context.companyId)),
          groups:
            typeof deps?.authorizedGroups === 'function' || Array.isArray(cfg?.authorizedGroups),
        }
      })
      ctx.actions.register('discover-tenants', async (params, context) => {
        requireOperator(params, context)
        const { companyId, actor } = context
        const cfg = await ctx.config.get(companyId)
        if (cfg?.localGrant !== undefined) {
          try {
            const name = cfg.authorizedGroups[0]
            if (deps?.authorizedGroups) throw Error()
            if (!(await confirmGroup(ctx, home, cfg, companyId, name, context)))
              await groupClient(home, companyId, cfg, name).exists()
            return { tenants: exclusive(cfg, companyId, [name]) }
          } catch {
            throw Error('Hermes connection unavailable')
          }
        }
        const { origin, href } = dashboardAddress(cfg?.baseUrl)
        if (
          !origin ||
          href !== origin + '/' ||
          cfg.token?.type !== 'secret_ref' ||
          !uuid.test(cfg.token.secretId)
        )
          throw Error('Missing connection')
        try {
          // Hermes returns board-wide labels even for a filtered card query.
          const allowed = deps?.authorizedGroups
            ? await deps.authorizedGroups({
                actor,
                companyId,
                origin,
                secretId: cfg.token.secretId,
              })
            : cfg.authorizedGroups
          if (!Array.isArray(allowed)) throw Error('Missing group authorization')
          const names = new Set(allowed)
          const token = await ctx.secrets.resolve(cfg.token, { companyId, configPath: 'token' })
          const { hermes } = await import('./hermes.js')
          const dashboard = hermes({
            baseUrl: cfg.baseUrl,
            board,
            token,
            tenant: '__clipspan_names_only__',
          })
          if (!names.size) {
            await dashboard.exists()
            return { tenants: [] }
          }
          const tenants = await dashboard.tenants()
          return {
            tenants: exclusive(
              cfg,
              companyId,
              tenants.filter((name) => names.has(name)),
            ),
          }
        } catch {
          throw Error('Hermes connection unavailable')
        }
      })
      const authority = deps?.leadership ?? local
      const leadershipReady = registerLeadership(ctx, {
        switchAgent: (params,context,key)=>cards.exclusive(context.companyId,async()=>{
          const result=await change(params,context,key)
          if (params.op==='switch:undo') await cards.off(context.companyId)
          return result
        }),
        ...authority,
        async open(options) {
          const { companyId, tenant } = options.base
          const cfg = await ctx.config.get(companyId)
          if (!exclusive(cfg, companyId, [tenant]).length) throw Error()
          if (cfg.localGrant !== undefined) {
            if (deps?.authorizedGroups) throw Error()
            if (!(await confirmGroup(ctx, home, cfg, companyId, tenant, options.context)))
              await groupClient(home, companyId, cfg, tenant).exists()
          }
          if (deps?.authorizedGroups) {
            const names = await deps.authorizedGroups({
              companyId,
              actor: options.context?.actor,
              readOnly: options.readOnly === true,
              origin: options.base.origin,
              secretId: cfg.token.secretId,
            })
            if (!Array.isArray(names) || !names.includes(tenant)) throw Error()
          } else if (
            !deps?.authorizedGroups &&
            cfg.authorizedGroups !== undefined &&
            (!Array.isArray(cfg.authorizedGroups) || !cfg.authorizedGroups.includes(tenant))
          )
            throw Error()
          return authority.open(options)
        },
      })
      let busy = false
      ctx.jobs.register('sync', async (job) => {
        if (!['schedule', 'manual'].includes(job.trigger) || busy) return
        busy = true
        try {
          const selected = await routes(ctx,configured)
          if (!selected.length) return
          const { hermes, sync } =
            deps?.hermes && deps?.sync
              ? deps
              : {
                  ...(await import('./hermes.js')),
                  ...(await import('./sync.js')),
                }
          for (const { companyId, tenant, mode, config } of selected) {
            try {
              if (mode==='signin') {
                await cards.run(companyId)
                continue
              }
              if (!(await leadershipReady({ companyId, tenant, config }))) {
                ctx.logger.warn('Clipspan: liderança não verificada', { companyId })
                continue
              }
              const dryRun = config.dryRun !== false
              let h
              if (config.localGrant) h = groupClient(home, companyId, config, tenant)
              else {
                const token = await ctx.secrets.resolve(config.token, {
                  companyId,
                  configPath: 'token',
                })
                if (typeof token !== 'string' || !token.trim()) throw new Error('Missing secret')
                h = hermes({ baseUrl: config.baseUrl, board, token, tenant })
              }
              const p = paperclip(ctx, { companyId, mode, dryRun })
              const key = {
                scopeKind: 'company',
                scopeId: companyId,
                namespace: board,
                stateKey: tenant,
              }
              const load = async () => (await ctx.state.get(key)) ?? null
              const save = async (value) => {
                if (!dryRun) await ctx.state.set(key, value)
              }
              if (!dryRun) await h.ensureBoard()
              else if (h.exists && !(await h.exists())) h.list = async () => []
              const result = await sync({ p, h, load, save, dryRun, mode, tenant, companyId })
              const conflicts = result.conflicts.length,
                errors = result.errors.length
              const counts = {
                tenant,
                created: result.created,
                updated: result.updated,
                unchanged: result.unchanged,
                conflicts,
                errors,
                dryRun,
              }
              if (errors || conflicts) ctx.logger.warn('Clipspan needs attention', counts)
              else if (dryRun || result.created || result.updated || job.trigger === 'manual')
                ctx.logger.info(dryRun ? 'Clipspan preview' : 'Clipspan synced', counts)
            } catch {
              ctx.logger.error('Clipspan company sync failed', { tenant })
            }
          }
        } catch {
          ctx.logger.error('Clipspan configuration or discovery failed')
        } finally {
          busy = false
        }
      })
    },
  })
}

const plugin = makePlugin()
export default plugin
runWorker(plugin, import.meta.url)
