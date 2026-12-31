import { dashboardAddress } from './dashboard.js'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
function check(ok) {
  if (!ok) throw Error('Dashboard access refused')
}

// Worker only. Callers authorize the specific operation and profile before opening.
export async function profileClient(ctx, { companyId, actor }, cfg, profile) {
  check(actor?.type === 'user' && actor.userId && actor.companyId === companyId && uuid.test(companyId))
  check(typeof profile === 'string' && /^[a-z][a-z0-9_-]{0,62}$/.test(profile) && profile !== 'default')
  check(JSON.stringify(await ctx.config.get(companyId)) === JSON.stringify(cfg))
  const base = dashboardAddress(cfg?.baseUrl)
  check(base.href && base.href === base.origin + '/')
  check(cfg.token?.type === 'secret_ref' && uuid.test(cfg.token.secretId))
  try {
    const token = await ctx.secrets.resolve(cfg.token, { companyId, configPath: 'token' })
    check(typeof token === 'string' && token && !/\s/.test(token))
    async function request(method, content) {
      try {
        const resp = await fetch(`${base.origin}/api/profiles/${profile}/soul`, {
          method,
          redirect: 'error',
          signal: AbortSignal.timeout(10000),
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: method === 'PUT' ? JSON.stringify({ content }) : undefined,
        })
        check(resp.ok)
        const value = await resp.json()
        if (method === 'PUT') return check(value.ok === true)
        check(value.exists === true && typeof value.content === 'string')
        return value.content
      } catch {
        throw Error('Dashboard request failed')
      }
    }
    return {
      readSoul: () => request('GET'),
      writeSoul: (content) => {
        check(typeof content === 'string' && content.trim() && Buffer.byteLength(content) <= 18000)
        return request('PUT', content)
      },
    }
  } catch {
    throw Error('Dashboard access refused')
  }
}
