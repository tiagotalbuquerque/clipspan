import test from 'node:test'
import assert from 'node:assert/strict'
import { createTestHarness } from '@paperclipai/plugin-sdk/testing'
import { pluginManifestV1Schema } from '@paperclipai/shared'
import manifest from '../src/manifest.js'
import { makePlugin } from '../src/worker.js'
import { paperclip } from '../src/paperclip.js'

const a = '10000000-0000-4000-8000-000000000001',
  b = '10000000-0000-4000-8000-000000000002'
const config = {
  enabled: true,
  baseUrl: 'https://example.org',
  token: { type: 'secret_ref', secretId: b, version: 'latest' },
  companies: [
    { companyId: a, tenant: 'one' },
    { companyId: b, tenant: 'two', mode: 'bidirectional' },
  ],
}
const stats = { created: 0, updated: 0, unchanged: 1, conflicts: [], errors: [] }

test('valid native manifest', () => {
  pluginManifestV1Schema.parse(manifest)
})

async function setup(settings, sync, verify = true, authorizedGroups) {
  const h = createTestHarness({ manifest, config: settings })
  const agents = [a, b].map((companyId, i) => ({
    companyId,
    id: crypto.randomUUID(),
    role: 'ceo',
    status: 'idle',
    adapterType: 'hermes_gateway',
    adapterConfig: { apiBaseUrl: `https://example.org/p/director-${i}` },
  }))
  h.seed({ companies: [{ id: a }, { id: b }], agents })
  const calls = []
  h.ctx.secrets.resolve = async (ref, scope) => {
    calls.push(scope)
    return 'sensitive'
  }
  await makePlugin({
    authorizedGroups,
    leadership: {
      open: async () => ({
        authorize: async () => true,
        probe: async (s) => ({ ...s, agentId: s.target, ready: true, assignable: true }),
      }),
    },
    sync,
    hermes: (opts) => ({
      opts,
      async ensureBoard() {
        calls.push('board')
      },
    }),
  }).definition.setup(h.ctx)
  if (verify && settings === config) {
    for (const [i, { companyId }] of agents.entries()) {
      const act = (op, args = {}) =>
        h.performAction(
          'leadership',
          { companyId, op, profile: `director-${i}`, ...args },
          { companyId, actor: { type: 'user', userId: 'operator', companyId } },
        )
      await act('existing')
      const preview = await act('preview')
      assert.ok(preview.ticket, preview.error)
      assert.equal((await act('confirm', { ticket: preview.ticket, confirm: true })).verified, true)
    }
  }
  return { ...h, calls, tick: () => h.runJob('sync', { trigger: 'schedule' }) }
}

test('no sync before leadership verification, including manual and dry run', async () => {
  const h = await setup(config, async () => stats, false)
  await h.tick()
  h.setConfig({ ...config, dryRun: false })
  await h.runJob('sync', { trigger: 'manual' })
  assert.deepEqual(h.calls, [])
})

test('a conflicting paused route blocks the verified company before any data access', async () => {
  const h = await setup(config, async () => stats)
  h.ctx.config.get = async id => id === a ? config : {enabled:false, companies:[{companyId:b,tenant:'one',mode:'off'}]}
  await h.tick()
  assert.deepEqual(h.calls, [])
})

test('only scheduled or administrator triggers and explicit unique routes', async () => {
  for (const settings of [
    {},
    {
      ...config,
      companies: [
        { companyId: a, tenant: 'x' },
        { companyId: b, tenant: 'x' },
      ],
    },
    { ...config, companies: [{ companyId: a, tenant: 'x', mode: 'off' }] },
  ]) {
    const h = await setup(settings, async () => stats)
    await h.tick()
    assert.deepEqual(h.calls, [])
  }
  const h = await setup(config, async () => stats)
  await h.runJob('sync', { trigger: 'retry' })
  assert.deepEqual(h.calls, [])
  await h.runJob('sync', { trigger: 'manual' })
  assert.equal(h.calls.length, 2)
})

test('preview, scoped secrets, single flight and isolated state', async () => {
  const seen = []
  const h = await setup(config, async (x) => {
    seen.push([x.companyId, x.h.opts.tenant, x.mode, x.dryRun, await x.load()])
    await x.save({ owner: x.companyId })
    return stats
  })
  await Promise.all([h.tick(), h.tick()])
  assert.deepEqual(
    h.calls,
    [a, b].map((companyId) => ({ companyId, configPath: 'token' })),
  )
  assert.deepEqual(seen, [
    [a, 'one', 'observe', true, null],
    [b, 'two', 'bidirectional', true, null],
  ])
  h.setConfig({ ...config, dryRun: false })
  await h.tick()
  await h.tick()
  assert.equal(h.calls.filter((x) => x === 'board').length, 4)
  assert.deepEqual(
    seen.slice(2).map((x) => x[4]),
    [null, null, { owner: a }, { owner: b }],
  )
})

test('service must recheck the group policy before reading cards', async () => {
  let allowed = true
  const h = await setup(config, async () => stats, true, async ({actor,readOnly}) =>
    actor || (allowed && readOnly) ? ['one','two'] : [])
  await h.tick()
  assert.equal(h.calls.length,2)
  allowed=false
  await h.tick()
  assert.equal(h.calls.length,2)
})
test('sanitizes failures and continues', async () => {
  const h = await setup(config, async () => {
    throw new Error('sensitive')
  })
  await h.tick()
  assert.equal(h.calls.length, 2)
  assert.doesNotMatch(JSON.stringify(h.logs), /sensitive/)
})

test('adapter reads to empty page, rejects cross-company, prevents writes', async () => {
  const row = {
    companyId: a,
    id: 'i',
    scope: 'board',
    description: null,
    priority: 'high',
    identifier: 'A-1',
    projectId: 'p',
  }
  const rows = [
    row,
    { ...row, id: 'j', scope: 'chat' },
    { ...row, id: 'k', hiddenAt: 'now' },
    { ...row, id: 'l', archivedAt: 'now' },
  ]
  const issues = { list: async ({ offset }) => rows.slice(offset, offset + 1) }
  const p = paperclip({ issues }, { companyId: a, mode: 'observe', dryRun: false })
  assert.deepEqual(
    (await p.list()).map((x) => x.identifier),
    ['A-1'],
  )
  await assert.rejects(p.create({ title: 't' }), /disabled/)
  await assert.rejects(p.update('i', { title: 't' }), /disabled/)
  rows.push({ ...row, companyId: b, id: 'm' })
  await assert.rejects(p.list(), /scope/)
  issues.list = async () => [row]
  await assert.rejects(p.list(), /Incomplete/)
})
