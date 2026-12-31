import { profileClient } from './profile-client.js'
import { createHash } from 'node:crypto'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const sha = (s) => createHash('sha256').update(s).digest('hex')
function check(ok) {
  if (!ok) throw new Error('Instruction sync refused')
}

// The checksum protects local edits; it is not a substitute for administrator approval.
export function mergeSoul(local, route, content) {
  check(typeof local === 'string' && typeof content === 'string' && content.trim())
  check(!/clipspan:|\0|\r/i.test(content) && sha(content) === route.digest)
  const owner = [route.companyId, route.source, route.target, route.profile].join(':')
  const start = `<!-- clipspan:begin:${owner}:`
  const end = '<!-- clipspan:end -->'
  const render = (text) => `${start}${sha(text)} -->\n${text}\n${end}`
  let next
  if (!local.includes('clipspan:')) {
    next = local + (local ? '\n\n' : '') + render(content) + '\n'
  } else {
    const a = local.indexOf(start),
      b = local.indexOf(end)
    check(a >= 0 && b > a && local.split('clipspan:').length === 3)
    const old = local.slice(a, b + end.length)
    const body = old.slice(old.indexOf('\n') + 1, -end.length - 1)
    check(old === render(body))
    next = local.slice(0, a) + render(content) + local.slice(b + end.length)
  }
  check(Buffer.byteLength(next) <= 18000)
  return next
}

export async function applyInstructions(ctx, params, context) {
  const { companyId, actor } = context
  check(
    actor?.type === 'user' && actor.userId && actor.companyId === companyId && uuid.test(companyId),
  )
  check(companyId === params.companyId)
  const cfg = await ctx.config.get(companyId)
  const r = cfg?.instructions
  check(r?.companyId === companyId && r.nonce === params.nonce && uuid.test(r.nonce))
  check(uuid.test(r.source) && uuid.test(r.target) && r.source !== r.target)
  check(/^[a-z][a-z0-9_-]{0,62}$/.test(r.profile) && r.profile !== 'default')
  mergeSoul('', r, params.content)
  const [source, target] = await Promise.all(
    [r.source, r.target].map((id) => ctx.agents.get(id, companyId)),
  )
  check(
    source?.companyId === companyId &&
      source.id === r.source &&
      source.adapterType &&
      source.adapterType !== 'hermes_gateway',
  )
  check(
    target?.companyId === companyId &&
      target.id === r.target &&
      target.adapterType === 'hermes_gateway',
  )
  check(!['terminated', 'rejected', 'pending_approval'].includes(target.status))
  const mapped = target.adapterConfig?.apiBaseUrl
  if (mapped) check(new URL(mapped).pathname.replace(/\/+$/, '') === '/p/' + r.profile)
  const key = {
    scopeKind: 'company',
    scopeId: companyId,
    namespace: 'instructions',
    stateKey: r.nonce,
  }
  check(!(await ctx.state.get(key)))
  const client = await profileClient(ctx, context, cfg, r.profile)
  const before = await client.readSoul()
  const next = mergeSoul(before, r, params.content)
  check(JSON.stringify(await ctx.config.get(companyId)) === JSON.stringify(cfg))
  check((await client.readSoul()) === before)
  // Spend the one-time consent before writing. A lost receipt is not replayed.
  await ctx.state.set(key, { status: 'attempted' })
  if (before !== next) await client.writeSoul(next)
  check((await client.readSoul()) === next)
  const receipt = { status: before === next ? 'unchanged' : 'applied', digest: r.digest }
  await ctx.state.set(key, receipt)
  return receipt
}