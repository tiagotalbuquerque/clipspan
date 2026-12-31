import { definePlugin, runWorker } from '@paperclipai/plugin-sdk'
import { paperclip } from './paperclip.js'

const board = 'paperclip'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/

// A scheduled invocation carries no company context. Discover configuration,
// not issues, and only accept each company's own opt-in for that company.
async function routes(ctx) {
  const ids = new Set(),
    tenants = new Map(),
    companies = new Map(),
    selected = []
  for (;;) {
    const page = await ctx.companies.list({ limit: 100, offset: ids.size })
    if (!Array.isArray(page) || page.length > 100) throw new Error('Invalid companies')
    if (!page.length) break
    for (const { id } of page) {
      if (!uuid.test(id) || ids.has(id) || ids.size >= 10000) throw new Error('Invalid company')
      ids.add(id)
      const config = await ctx.config.get(id)
      if (config?.enabled !== true) continue
      if (!Array.isArray(config.companies)) throw new Error('Invalid mapping')
      const local = new Set()
      for (const { companyId, tenant, mode = 'observe' } of config.companies) {
        if (
          !uuid.test(companyId) ||
          typeof tenant !== 'string' ||
          !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(tenant) ||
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
          config.token?.type !== 'secret_ref' ||
          !uuid.test(config.token.secretId)
        )
          throw new Error('Invalid connection')
        selected.push({ companyId, tenant, mode, config })
      }
    }
  }
  return selected
}

export function makePlugin(deps) {
  return definePlugin({
    multiCompanyConfig: true,
    async setup(ctx) {
      let busy = false
      ctx.jobs.register('sync', async (job) => {
        if (!['schedule', 'manual'].includes(job.trigger) || busy) return
        busy = true
        try {
          const selected = await routes(ctx)
          if (!selected.length) return
          const { hermes, sync } = deps ?? {
            ...(await import('./hermes.js')),
            ...(await import('./sync.js')),
          }
          for (const { companyId, tenant, mode, config } of selected) {
            try {
              const dryRun = config.dryRun !== false
              const token = await ctx.secrets.resolve(config.token, { companyId, configPath: 'token' })
              if (typeof token !== 'string' || !token.trim()) throw new Error('Missing secret')
              const h = hermes({ baseUrl: config.baseUrl, board, token, tenant })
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
