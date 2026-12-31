import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, chmod } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTestHarness } from '@paperclipai/plugin-sdk/testing'
import { makePlugin } from '../src/worker.js'
import manifest from '../src/manifest.js'
import { serveGroup, groupClient } from '../src/group.js'

test('a private grant is single-company, single-group, revocable and not a leadership receipt', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'cs-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const companyId = crypto.randomUUID(),
    other = crypto.randomUUID()
  const scope = { companyId, tenant: 'Studio', origin: 'http://127.0.0.1:9119' }
  let reads = 0,
    writes = 0
  const panel = {
    exists: async () => (++reads, true),
    list: async () => [],
    create: async () => ++writes,
  }
  const stop = await serveGroup(home, scope, panel)
  t.after(stop)
  const h = createTestHarness({ manifest, config: {} })
  const register = h.ctx.actions.register.bind(h.ctx.actions)
  let status
  h.ctx.actions.register = (name, fn) => {
    if (name === 'setup-status') status = fn
    return register(name, fn)
  }
  await makePlugin({ pairHome: home }).definition.setup(h.ctx)
  const call = (key, id = companyId, actorId = id) =>
    h.performAction(
      key,
      { companyId: id },
      { companyId: id, actor: { type: 'user', companyId: actorId, userId: 'fixture' } },
    )
  await assert.rejects(
    status(
      { companyId },
      { companyId, actor: { type: 'user', userId: 'fixture', companyId: other } },
    ),
  )
  assert.equal((await call('setup-status', other)).offer, undefined)
  const { offer, leadership } = await call('setup-status')
  assert.equal(leadership, false)
  assert.deepEqual(Object.keys(offer).sort(), ['grant', 'origin', 'tenant'])
  assert.equal(offer.tenant, scope.tenant)
  assert.equal(reads, 0)
  const cfg = {
    localGrant: offer.grant,
    baseUrl: offer.origin,
    authorizedGroups: ['Studio'],
    enabled: false,
    companies: [{ companyId, tenant: 'Studio', mode: 'off' }],
  }
  h.ctx.config.get = async () => cfg
  assert.deepEqual(await call('discover-tenants'), { tenants: ['Studio'] })
  assert.equal(reads, 1)
  await assert.rejects(call('discover-tenants', other))
  const client = groupClient(home, companyId, cfg, 'Studio')
  assert.deepEqual(await client.list(), [])
  await assert.rejects(groupClient(home, companyId, cfg, 'Finance').list())
  await assert.rejects(
    groupClient(home, companyId, { ...cfg, baseUrl: 'https://other.invalid' }, 'Studio').list(),
  )
  await assert.rejects(
    groupClient(home, companyId, { ...cfg, localGrant: crypto.randomUUID() }, 'Studio').list(),
  )
  cfg.enabled = true
  cfg.companies[0].mode = 'observe'
  h.seed({ companies: [{ id: companyId }] })
  await h.runJob('sync', { trigger: 'manual' })
  assert.equal(reads, 1)
  assert.equal(writes, 0)
  await chmod(join(home, '.clipspan'), 0o755)
  await assert.rejects(client.list())
  await chmod(join(home, '.clipspan'), 0o700)
  assert.deepEqual(await client.list(), [])
  const future = performance.now() + 3600001
  const clock = t.mock.method(performance, 'now', () => future)
  await assert.rejects(client.list())
  await assert.rejects(call('discover-tenants'))
  clock.mock.restore()
  await stop()
  await assert.rejects(client.list())
  await assert.rejects(call('discover-tenants'))
})
