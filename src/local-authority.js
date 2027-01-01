import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { lstat } from 'node:fs/promises'
import { request } from 'node:http'
import { createHash } from 'node:crypto'
import { getAgentWorkEligibility } from '@paperclipai/shared'

// The path never comes from config or action parameters. No fallback to TCP.
export { socket as privateSocket }
async function socket(home, companyId) {
  const dir = join(home, '.clipspan')
  const path = join(dir, companyId)
  const parent = await lstat(dir),
    file = await lstat(path)
  if (
    !parent.isDirectory() ||
    !file.isSocket() ||
    [parent, file].some((s) => s.uid !== process.getuid() || s.mode & 0o077)
  )
    throw Error()
  return path
}

export async function challenge(home, scope) {
  return (await pairedRequest(home, scope, '/check', scope)).lease
}
export async function pairedRequest(home, scope, path, payload) {
  const result = await privateRequest(home, scope.companyId, path, payload)
  if (!/^[a-f0-9]{64}$/.test(result.lease)) throw Error()
  return result
}
export async function privateRequest(home, name, path, payload) {
  if (!/^(?:signin|[a-f0-9-]{36})$/.test(name)) throw Error()
  const socketPath = await socket(home, name)
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        method: 'POST',
        agent: false,
        signal: AbortSignal.timeout(name === 'signin' ? 35000 : 4500),
        headers: { 'Content-Type': 'application/json' },
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('error', reject)
        res.on('data', (chunk) => {
          body += chunk
          if (body.length > 120000) req.destroy(Error())
        })
        res.on('end', () => {
          try {
            if (res.statusCode !== 200) throw Error()
            resolve(JSON.parse(body))
          } catch (e) {
            reject(e)
          }
        })
      },
    )
    req.on('error', reject)
    req.end(JSON.stringify(payload))
  })
}

export function localAuthority(ctx, home = fileURLToPath(new URL('../', import.meta.url))) {
  return {
    async available(id) {
      try {
        await socket(home, id)
        return true
      } catch {
        return false
      }
    },
    async open({ base, context, readOnly }) {
      const cfg = await ctx.config.get(base.companyId)
      if (!Array.isArray(cfg.authorizedGroups) || !cfg.authorizedGroups.includes(base.tenant))
        throw Error()
      async function validate(s) {
        const { companyId, tenant, origin } = base
        const target = s.target ?? s.source
        const { gateway, profile } = s
        if (!profile || !gateway || !target) throw Error()
        const lease = await challenge(home, { companyId, tenant, origin, target, profile, gateway })
        const agents = [],
          seen = new Set()
        for (;;) {
          const page = await ctx.agents.list({ companyId, limit: 100, offset: agents.length })
          if (!Array.isArray(page) || page.length > 100) throw Error()
          if (!page.length) break
          for (const a of page) {
            if (a.companyId !== companyId || !a.id || seen.has(a.id) || seen.size >= 10000)
              throw Error()
            seen.add(a.id)
            agents.push(a)
          }
        }
        const agent = agents.find((a) => a.id === target)
        for (const other of agents) {
          if (other.id === target || other.adapterType !== 'hermes_gateway') continue
          if (
            decodeURIComponent(new URL(other.adapterConfig.apiBaseUrl).pathname).replace(
              /\/+$/,
              '',
            ) ===
            '/p/' + profile
          )
            throw Error()
        }
        if (
          agent?.role !== 'ceo' ||
          agent.lifecycleState !== 'ready' ||
          agent.adapterConfig?.apiKey?.type !== 'secret_ref' ||
          agent.adapterType !== 'hermes_gateway' ||
          agent.adapterConfig?.apiBaseUrl !== gateway ||
          agents.some((a) => a.reportsTo === undefined)
        )
          throw Error()
        const eligibility = getAgentWorkEligibility({ agent, agents })
        if (!eligibility.assignable || !eligibility.invokable) throw Error()
        return createHash('sha256')
          .update(JSON.stringify([lease, agent.adapterConfig, agent.reportsTo]))
          .digest('hex')
      }
      return {
        async authorize(s) {
          if (s.op === 'sync') return Boolean(s.linked && s.linked === s.profile)
          if (
            readOnly ||
            !context?.actor?.userId ||
            !s.linked ||
            s.linked !== s.profile ||
            !['inspect', 'existing', 'preview', 'confirm'].includes(s.op)
          )
            return false
          if (['inspect', 'existing'].includes(s.op)) await validate(s)
          return true
        },
        async probe(s) {
          const revision = await validate(s)
          return { ...s, agentId: s.target, ready: true, assignable: true, revision }
        },
        requireAdminSave: true,
      }
    },
  }
}
