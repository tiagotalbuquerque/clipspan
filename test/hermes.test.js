import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { hermes } from '../src/hermes.js'

const config = { baseUrl: 'http://127.0.0.1', board: 'paperclip', tenant: 'org', token: 'test-secret' }
const task = {
  id: 't_1',
  tenant: 'org',
  title: 'one',
  body: '',
  priority: 1,
  status: 'triage',
  assignee: null,
}
async function setup(t, replies) {
  const calls = []
  const server = createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    calls.push([req.method, req.url, req.headers.authorization, raw && JSON.parse(raw)])
    const reply = replies.shift()
    res.writeHead(reply?.code ?? 200, { 'content-type': 'application/json', location: '/redirect' })
    res.end(JSON.stringify(reply))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  return [hermes({ ...config, baseUrl: `${config.baseUrl}:${server.address().port}` }), calls]
}

test('rejects unsafe configuration', () => {
  for (const change of [
    { board: 'default' },
    { board: 'other' },
    { board: undefined },
    { tenant: ' ' },
    { token: '' },
    { baseUrl: 'http://example.org' },
    { baseUrl: 'https://user:pass@example.org' },
    { baseUrl: 'https://example.org?x' },
  ]) {
    assert.throws(() => hermes({ ...config, ...change }))
  }
})

test('explicit provisioning without switching, complete tenant-only snapshot', async (t) => {
  const [api, calls] = await setup(t, [
    { boards: [] },
    { board: { slug: 'paperclip' } },
    { boards: [{ slug: 'paperclip' }] },
    {
      columns: [
        { tasks: [task, { ...task, tenant: 'other' }] },
        { tasks: [{ ...task, id: 't_2', status: 'archived' }] },
      ],
    },
  ])
  await api.ensureBoard()
  assert.deepEqual(
    (await api.list()).map((x) => x.id),
    ['t_1', 't_2'],
  )
  assert.equal(calls[1][3].switch, false)
  assert.equal(calls[1][3].slug, 'paperclip')
  assert.ok(calls.every((c) => c[2] === 'Bearer test-secret'))
  assert.match(calls.at(-1)[1], /board=paperclip.*tenant=org.*include_archived=true/)
})

test('create with scratch and key; status patch checks tenant', async (t) => {
  const [api, calls] = await setup(t, [
    { task },
    { task },
    { task: { ...task, status: 'ready' } },
    { task: { ...task, status: 'done' } },
  ])
  const result = await api.create({ title: 'one', body: '', priority: 1, status: 'done' }, 'stable')
  assert.equal(result.status, 'done')
  assert.deepEqual(calls[0][3], {
    title: 'one',
    body: '',
    priority: 1,
    workspace_kind: 'scratch',
    tenant: 'org',
    triage: true,
    idempotency_key: 'stable',
  })
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['POST', 'GET', 'PATCH', 'PATCH'],
  )
  assert.deepEqual(calls[2][3], { status: 'ready' })
  assert.deepEqual(calls[3][3], { status: 'done', summary: 'Marked done in Paperclip' })
  assert.ok(calls.every((c) => c[1].endsWith('?board=paperclip')))
})

test('no writes across tenants, assigned tasks, invalid IDs or fields', async (t) => {
  const [api, calls] = await setup(t, [
    { task: { ...task, tenant: 'other' } },
    { task: { ...task, assignee: 'worker' } },
  ])
  for (const change of [{ title: 'a' }, { title: 'b' }, { assignee: 'x' }, { status: 'running' }])
    await assert.rejects(api.update(task.id, change))
  await assert.rejects(api.update('..', { body: 'x' }))
  await assert.rejects(api.create({ title: 'a', tenant: 'other' }, 'x'))
  assert.deepEqual(
    calls.map((c) => c[0]),
    ['GET', 'GET'],
  )
})

test('reject redirects, redacts errors, fails closed on malformed snapshots and archived boards', async (t) => {
  const [api, calls] = await setup(t, [
    { code: 302 },
    { code: 403, detail: config.token },
    { columns: [{ tasks: null }] },
    { boards: [{ slug: 'paperclip', archived: true }] },
  ])
  await assert.rejects(api.list(), /302/)
  await assert.rejects(api.list(), (e) => /403/.test(e.message) && !e.message.includes(config.token))
  await assert.rejects(api.list())
  await assert.rejects(api.ensureBoard())
  assert.equal(calls.length, 4)
})
