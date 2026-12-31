import test from 'node:test'
import assert from 'node:assert/strict'
import { sync } from '../src/sync.js'

function side(rows) {
  return {
    rows,
    list: async () => structuredClone(rows),
    async create(fields) {
      const row = { ...fields, id: String(rows.length + 1) }
      rows.push(row)
      return { ...row }
    },
    async update(id, patch) {
      return {
        ...Object.assign(
          rows.find((x) => x.id === id),
          patch,
        ),
      }
    },
  }
}
const task = {
  id: 'p',
  companyId: 'acme',
  title: 'Fix',
  description: 'Example',
  priority: 'medium',
  status: 'todo',
}
const card = { id: 'h', tenant: 'team', title: 'New', body: 'text', priority: 0, status: 'ready' }
function pair(mode = 'bidirectional') {
  let data = null
  const p = side([{ ...task }]),
    h = side([])
  const create = h.create.bind(h)
  h.create = (fields) => create({ ...fields, tenant: 'team' })
  const run = (opts = {}) =>
    sync({
      p,
      h,
      load: async () => structuredClone(data),
      save: async (d) => {
        data = structuredClone(d)
      },
      companyId: 'acme',
      tenant: 'team',
      mode,
      dryRun: false,
      ...opts,
    })
  return { p, h, run, state: () => structuredClone(data) }
}
test('dry run and off never mutate', async () => {
  const { p, h, run } = pair()
  assert.equal((await run({ dryRun: true })).created, 1)
  p.list = () => assert.fail()
  await run({ mode: 'off' })
  assert.equal(h.rows.length, 0)
})
test('round trip, close, reopen and no echo', async () => {
  const { p, h, run } = pair()
  await run()
  assert.equal(h.rows.length, 1)
  assert.equal(h.rows[0].tenant, 'team')
  assert.ok(!h.rows[0].assignee)
  h.rows[0].status = 'done'
  await run()
  assert.equal(p.rows[0].status, 'done')
  h.rows[0].status = 'ready'
  await run()
  assert.equal(p.rows[0].status, 'todo')
  assert.equal((await run()).unchanged, 1)
  p.rows[0].priority = 'critical'
  h.rows[0].title = 'Changed'
  await run()
  assert.equal(h.rows[0].priority, 2)
  assert.equal(p.rows[0].title, 'Changed')
})
test('observe never calls Paperclip writes and does not replay local edits on promotion', async () => {
  const { p, h, run } = pair('observe')
  p.create = p.update = () => assert.fail()
  await run()
  h.rows[0].status = 'done'
  h.rows.push({ ...card })
  await run()
  assert.equal(h.rows[0].status, 'ready')
  assert.equal(p.rows[0].status, 'todo')
  assert.equal((await run({ mode: 'bidirectional' })).errors.length, 0)
  assert.equal(p.rows.length, 1)
})
test('first import does not publish preexisting cards; new cards require the configured tenant', async () => {
  const { p, h, run } = pair()
  h.rows.push({ ...card, id: 'old' })
  await run()
  h.rows.push(
    { ...card },
    { ...card, id: 'outside', tenant: 'elsewhere' },
    { ...card, id: 'assigned', assignee: 'agent' },
  )
  await run()
  assert.equal(p.rows.length, 2)
  assert.equal(p.rows[1].description, 'text')
  assert.equal((await run()).created, 0)
})
test('promotion enables each link only after its own successful baseline', async () => {
  const { p, h, run } = pair()
  p.rows.push({ ...task, id: 'assigned' }, { ...task, id: 'healthy' })
  await run({ mode: 'observe' })
  const [failed, skipped, healthy] = h.rows
  failed.title = skipped.title = 'Observation only'
  skipped.assignee = 'agent'
  const update = h.update
  h.update = async () => {
    throw Error('offline')
  }
  const promotion = await run()
  assert.equal(promotion.errors.length, 1)
  assert.equal(promotion.conflicts.length, 1)
  h.update = update
  healthy.title = 'Live'
  await run()
  assert.deepEqual(p.rows.map((x) => x.title), ['Fix', 'Fix', 'Live'])
  assert.equal(failed.title, 'Fix')
  delete skipped.assignee
  failed.title = 'After retry'
  await run()
  assert.equal(skipped.title, 'Fix')
  skipped.title = 'After unassign'
  await run()
  assert.deepEqual(p.rows.map((x) => x.title), ['After retry', 'After unassign', 'Live'])
})
test('concurrent status edits conflict even when both Paperclip stages project to ready', async () => {
  const { p, h, run } = pair()
  await run()
  p.rows[0].status = 'in_progress'
  h.rows[0].status = 'blocked'
  assert.equal((await run()).conflicts[0]?.reason, 'both-edited:status')
  assert.equal(p.rows[0].status, 'in_progress')
  assert.equal(h.rows[0].status, 'blocked')
  h.rows[0].status = 'ready'
  await run()
  h.rows[0].status = 'blocked'
  await run()
  assert.equal(p.rows[0].status, 'blocked')
})
test('legacy links need a confirmed status before accepting inbound status edits', async () => {
  const { p, h, run, state } = pair()
  await run()
  const legacy = state()
  legacy.links = legacy.links.map(({ p, h, base }) => ({ p, h, base }))
  h.rows[0].status = 'blocked'
  assert.equal((await run({ load: () => legacy })).conflicts[0]?.reason, 'both-edited:status')
  assert.equal(p.rows[0].status, 'todo')
  h.rows[0].status = 'ready'
  assert.equal((await run()).unchanged, 1)
  h.rows[0].status = 'blocked'
  await run()
  assert.equal(p.rows[0].status, 'blocked')
})
test('conflicts and missing rows cannot silently overwrite or duplicate', async () => {
  const { p, h, run } = pair()
  await run()
  p.rows[0].title = 'left'
  h.rows[0].title = 'right'
  assert.equal((await run()).conflicts.length, 1)
  assert.equal((await run()).conflicts.length, 1)
  h.rows.length = 0
  assert.equal((await run()).created, 0)
  assert.equal(h.rows.length, 0)
})
test('ambiguous create blocks retries even after restart', async () => {
  const { p, h, run } = pair()
  await run()
  h.rows.push({ ...card })
  const create = p.create.bind(p)
  p.create = async (fields) => {
    await create(fields)
    throw Error('response lost')
  }
  assert.equal((await run()).errors.length, 1)
  await run()
  assert.equal(p.rows.length, 2)
  assert.equal(h.rows.length, 2)
})
test('never claim running; defaults to observation and rejects a changed route', async () => {
  const { p, h, run } = pair()
  p.rows[0].status = 'in_progress'
  await run({ mode: undefined })
  assert.notEqual(h.rows[0].status, 'running')
  assert.match(h.rows[0].body, /in_progress/)
  await assert.rejects(run({ tenant: 'other' }))
  assert.equal((await run({ mode: undefined })).unchanged, 1)
})
