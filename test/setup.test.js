import test from 'node:test'
import assert from 'node:assert/strict'
import manifest from '../src/manifest.js'
import { makePlugin } from '../src/worker.js'
import { createTestHarness } from '@paperclipai/plugin-sdk/testing'

test('custom settings page replaces technical configuration', () => {
  assert.ok(manifest.capabilities.includes('instance.settings.register'))
  assert.equal(manifest.ui.slots.find((x) => x.type === 'settingsPage').exportName, 'ClipspanPage')
})
test('discovery uses saved company credentials only and returns unique names, not task data', async (t) => {
  const companyId = crypto.randomUUID(),
    secretId = crypto.randomUUID()
  const h = createTestHarness({
    manifest,
    config: {
      enabled: false,
      baseUrl: 'http://localhost:9119',
      token: { type: 'secret_ref', secretId },
    },
  })
  await makePlugin({
    authorizedGroups: async ({ actor, companyId: id, origin }) => {
      assert.equal(actor.userId, 'operator')
      assert.equal(id, companyId)
      assert.equal(origin, 'http://localhost:9119')
      return ['ExampleGroup', 'loop']
    },
  }).definition.setup(h.ctx)
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  let count = 0
  h.ctx.secrets.resolve = async (ref, scope) => {
    assert.equal(scope.companyId, companyId)
    assert.equal(ref.secretId, secretId)
    return 'private'
  }
  globalThis.fetch = async (url, opts) => {
    const u = new URL(url)
    assert.equal(u.origin, 'http://localhost:9119')
    assert.equal(opts.method, 'GET')
    count++
    return Response.json(
      u.pathname.endsWith('/boards')
        ? { boards: [{ slug: 'default' }, { slug: 'paperclip' }] }
        : {
            tenants: ['ExampleGroup', 'loop', 'loop', 'unusable/slug', 'other-company'],
            columns: [{ tasks: [{ body: 'private' }] }],
          },
    )
  }
  const call = (type) =>
    h.performAction(
      'discover-tenants',
      { companyId, baseUrl: 'https://ignored.invalid' },
      { companyId, actor: { type, userId: 'operator', companyId } },
    )
  await assert.rejects(call('agent'))
  assert.equal(count, 0)
  assert.deepEqual(await call('user'), { tenants: ['ExampleGroup', 'loop'] })
  assert.equal(count, 3)
})

test('preflight is inert and unscoped board names cannot be requested by the browser', async () => {
  const companyId = crypto.randomUUID()
  const h = createTestHarness({
    manifest,
    config: {
      baseUrl: 'https://example.invalid',
      token: { type: 'secret_ref', secretId: crypto.randomUUID() },
    },
  })
  let reads = 0
  h.ctx.secrets.resolve = async () => {
    reads++
    throw Error()
  }
  await makePlugin().definition.setup(h.ctx)
  const call = (key, type = 'user') =>
    h.performAction(
      key,
      { companyId, leadership: true, authorizedGroups: ['other-company'] },
      { companyId, actor: { type, userId: 'operator', companyId } },
    )
  await assert.rejects(call('setup-status', 'agent'))
  assert.deepEqual(await call('setup-status'), { leadership: false, groups: false })
  await assert.rejects(call('discover-tenants'))
  assert.equal(reads, 0)
})

test('company settings can authorize discovery without a custom provider', async (t) => {
  const companyId = crypto.randomUUID()
  const h = createTestHarness({
    manifest,
    config: {
      baseUrl: 'https://example.invalid',
      token: { type: 'secret_ref', secretId: crypto.randomUUID() },
      authorizedGroups: ['design'],
    },
  })
  await makePlugin().definition.setup(h.ctx)
  h.ctx.secrets.resolve = async () => 'fixture'
  t.mock.method(globalThis, 'fetch', async (url) =>
    Response.json(
      String(url).includes('/boards?')
        ? { boards: [{ slug: 'paperclip' }] }
        : { tenants: ['design', 'finance'] },
    ),
  )
  const call = (key) =>
    h.performAction(
      key,
      { companyId, authorizedGroups: ['finance'] },
      { companyId, actor: { type: 'user', userId: 'operator', companyId } },
    )
  assert.deepEqual(await call('setup-status'), { leadership: false, groups: true })
  assert.deepEqual(await call('discover-tenants'), { tenants: ['design'] })
  const other = crypto.randomUUID()
  const cfg = await h.ctx.config.get(companyId)
  h.seed({ companies: [{ id: companyId }, { id: other }] })
  h.ctx.config.get = async () => ({
    ...cfg,
    companies: [{ companyId: other, tenant: 'design', mode: 'off' }],
  })
  assert.deepEqual(await call('discover-tenants'), { tenants: [] })
})
