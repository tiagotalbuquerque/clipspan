import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createTestHarness } from '@paperclipai/plugin-sdk/testing'
import { applyInstructions } from '../src/instructions.js'
import manifest from '../src/manifest.js'
import { mergeSoul } from '../src/instructions.js'

const companyId = '10000000-0000-4000-8000-000000000001'
const source = '10000000-0000-4000-8000-000000000002'
const target = '10000000-0000-4000-8000-000000000003'
const text = '# Example\nOrientar a equipe.'
const digest = (s) => createHash('sha256').update(s).digest('hex')
const route = {
  companyId,
  source,
  target,
  profile: 'example-agent',
  digest: digest(text),
  nonce: crypto.randomUUID(),
}
const local = 'Local policy\n\nDo not publish.\n'

test('preserves local text; only replaces an intact block with the same owner', () => {
  const first = mergeSoul(local, route, text)
  assert.ok(first.startsWith(local) && first.includes(text))
  assert.equal(mergeSoul(first, route, text), first)
  const next = text + ' More.'
  const second = mergeSoul(first, { ...route, digest: digest(next) }, next)
  assert.equal(second.split('# Example').length, 2)
  assert.throws(() => mergeSoul(first.replace('Orientar', 'Edited'), route, text))
  assert.throws(() => mergeSoul(first, { ...route, companyId: target }, text))
  assert.throws(() => mergeSoul(first.slice(0, -12), route, text))
  for (const bad of ['', '  ', 'a'.repeat(30000), '<!-- clipspan:fake -->', '\u0000'])
    assert.throws(() => mergeSoul(local, { ...route, digest: digest(bad) }, bad))
})

export async function setup(connection, instructions = route) {
  const h = createTestHarness({ manifest, config: { ...connection, enabled: false, instructions } })
  h.seed({
    companies: [{ id: companyId }],
    agents: [
      { companyId, id: source, adapterType: 'codex_local' },
      {
        companyId,
        id: target,
        adapterType: 'hermes_gateway',
        adapterConfig: { apiBaseUrl: 'http://127.0.0.1:8642/p/example-agent' },
      },
    ],
  })
  h.ctx.secrets.resolve = async () => 'testing'
  h.ctx.actions.register('apply-instructions', (params, context) =>
    applyInstructions(h.ctx, params, context),
  )
  return (params = {}, type = 'user', org = companyId) =>
    h.performAction(
      'apply-instructions',
      { companyId: org, content: text, nonce: route.nonce, ...params },
      { companyId: org, actor: { type, userId: 'admin', companyId: org } },
    )
}

test('worker requires scoped user, approved revision, named target and one-use approval', async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  const conn = { baseUrl: 'http://127.0.0.1:9119', token: { type: 'secret_ref', secretId: target } }
  let soul = local,
    writes = 0,
    reads = 0
  globalThis.fetch = async (url, opts) => {
    assert.equal(String(url), conn.baseUrl + '/api/profiles/example-agent/soul')
    assert.equal(opts.redirect, 'error')
    if (opts.method === 'PUT') {
      writes++
      soul = JSON.parse(opts.body).content
      return Response.json({ ok: true })
    }
    reads++
    return Response.json({ exists: true, content: soul })
  }
  const run = await setup(conn)
  for (const args of [
    [{}, 'agent'],
    [{}, 'user', target],
    [{ content: 'tampered' }],
    [{ nonce: source }],
  ])
    await assert.rejects(run(...args))
  for (const change of [
    { profile: 'default' },
    { profile: '../x' },
    { target: source },
    { source: target },
    { companyId: target },
  ])
    await assert.rejects((await setup(conn, { ...route, ...change }))())
  assert.equal(reads, 0)
  const result = await run()
  assert.equal(result.status, 'applied')
  assert.ok(soul.includes(text))
  assert.equal(writes, 1)
  assert.doesNotMatch(JSON.stringify(result), /Orientar|testing|Local policy/)
  await assert.rejects(run())
  assert.equal(writes, 1)
})
