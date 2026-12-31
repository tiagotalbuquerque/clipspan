import test from 'node:test'
import assert from 'node:assert/strict'
import { registerLeadership, createIsolatedProfile, readLeadershipFile } from '../src/leadership.js'
const companyId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
const profile = 'direcao'
const context = { companyId, actor: { companyId, type: 'user', userId: 'board' } }
function fixture() {
  const cfg = {
    baseUrl: 'https://dashboard.example',
    token: { type: 'secret_ref', secretId: id },
    companies: [{ companyId, tenant: 'one' }],
  }
  const agent = {
    id,
    companyId,
    name: 'Direção',
    role: 'ceo',
    adapterType: 'codex_local',
    status: 'idle',
  }
  const rows = [agent, { ...agent, id: companyId, name: 'CEO', role: 'engineer' }]
  let handler,
    state,
    soul = 'Política local',
    changes = 0
  const ctx = {
    config: { get: async () => cfg },
    actions: {
      register: (key, h) => {
        assert.equal(key, 'leadership')
        handler = h
      },
    },
    state: {
      get: async () => state,
      set: async (k, v) => {
        state = v
      },
    },
    agents: {
      get: async (id) => rows.find((a) => a.id === id),
      list: async ({ offset }) => rows.slice(offset, offset + 1),
    },
  }
  const gateway = 'https://gateway.example/p/direcao'
  const client = {
    authorize: async () => true,
    authorizeTransition: async () => true,
    instructions: async () => ({
      agentId: id,
      companyId,
      path: 'AGENTS.md',
      content: 'Decidir com cuidado.',
    }),
    plan: async () => ({ kind: 'switch', target: id, gateway, revision: '1' }),
    probe: async (s) => ({
      companyId,
      tenant: 'one',
      profile,
      gateway,
      agentId: s.target,
      ready: true,
      assignable: true,
    }),
    transition: async (s) => {
      changes++
      assert.equal(s.source, id)
      assert.equal(s.expectedSoul, soul)
      soul = s.nextSoul
      Object.assign(agent, {
        adapterType: 'hermes_gateway',
        adapterConfig: { apiBaseUrl: gateway },
      })
      return { verified: true, historyPreserved: true, instructionsPreserved: true }
    },
  }
  const gate = registerLeadership(ctx, {
    open: async () => client,
    profileClient: async () => ({ readSoul: async () => soul }),
  })
  const raw = (op, p = {}, c = context) => handler({ companyId, op, profile, ...p }, c)
  const act = async (op, p = {}, c = context) => {
    if (op === 'preview' || op === 'create') await raw(op === 'preview' ? 'existing' : 'new', {}, c)
    return raw(op, p, c)
  }
  const check = () => gate({ companyId, tenant: 'one', config: cfg })
  return {
    act,
    raw,
    check,
    agent,
    client,
    rows,
    cfg,
    get soul() {
      return soul
    },
    get changes() {
      return changes
    },
  }
}
test('an expired review, admin identity and a link receipt cannot authorize migration', async (t) => {
  const f = fixture()
  f.agent.role = 'engineer'
  assert.ok((await f.act('inspect')).error)
  f.agent.role = 'ceo'
  const first = await f.act('preview')
  assert.ok(first.ticket)
  const future = Date.now() + 301000
  t.mock.method(Date, 'now', () => future)
  assert.ok((await f.act('confirm', { ticket: first.ticket, confirm: true })).error)
  f.cfg.linkApproval = 'a'.repeat(64)
  const next = await f.act('preview')
  assert.ok(next.ticket)
  delete f.client.authorizeTransition
  const admin = { companyId, actor: { ...context.actor, isInstanceAdmin: true } }
  assert.ok((await f.act('confirm', { ticket: next.ticket, confirm: true }, admin)).error)
  assert.equal(f.changes, 0)
  assert.equal(await f.check(), false)
})
test('explicit branch, cancellation, scoped options, approval and revocation', async () => {
  const f = fixture()
  assert.ok((await f.raw('preview')).error)
  f.client.profiles = async () => ['other', profile, profile, 'default']
  f.client.authorize = async (s) => s.profile !== 'other'
  assert.deepEqual((await f.raw('existing')).profiles, [profile])
  assert.ok((await f.raw('preview', { profile: 'other' })).error)
  const { ticket } = await f.act('preview')
  assert.ok(ticket)
  assert.equal((await f.raw('cancel', { ticket })).cancelled, true)
  assert.ok((await f.act('confirm', { ticket, confirm: true })).error)
  const p = await f.act('preview')
  f.client.authorizeTransition = async () => false
  assert.ok((await f.act('confirm', { ticket: p.ticket, confirm: true })).error)
  assert.equal(f.changes, 0)
  f.client.authorizeTransition = async () => true
  await migrate(f)
  f.client.authorize = async () => false
  assert.equal(await f.check(), false)
})
async function migrate(f) {
  const p = await f.act('preview')
  assert.equal(p.preview, 'Decidir com cuidado.')
  assert.equal(f.changes, 0)
  const args = { ticket: p.ticket, confirm: true }
  assert.equal((await f.act('confirm', args)).verified, true)
  assert.equal((await f.act('confirm', args)).verified, undefined)
}
test('changing group invalidates choice; failed confirmation cannot be revived', async () => {
  const f = fixture()
  await f.raw('existing')
  f.cfg.companies[0].tenant = 'two'
  assert.ok((await f.raw('preview')).error)
  f.cfg.companies[0].tenant = 'one'
  const { ticket } = await f.act('preview')
  f.client.authorize = async () => false
  assert.ok((await f.raw('confirm', { ticket, confirm: true })).error)
  f.client.authorize = async () => true
  assert.ok((await f.raw('confirm', { ticket, confirm: true })).error)
  assert.equal(f.changes, 0)
})
test('role, one-use confirmation, local policy, live company gate and drift', async () => {
  const f = fixture()
  assert.equal(await f.check(), false)
  assert.equal((await f.act('inspect')).source, id)
  await migrate(f)
  assert.match(f.soul, /^Política local\n\n<!-- clipspan:begin:/)
  assert.equal(f.changes, 1)
  assert.equal(await f.check(), true)
  f.agent.status = 'paused'
  assert.equal(await f.check(), false)
  f.agent.status = 'idle'
  f.cfg.baseUrl = 'https://other.example'
  assert.equal(await f.check(), false)
})
test('no credentials, roster, unauthorized, ambiguous or cross-company access', async () => {
  const f = fixture()
  assert.ok((await f.act('inspect', {}, { ...context, companyId: id })).error)
  f.client.authorize = async () => false
  assert.ok((await f.act('preview')).error)
  f.client.authorize = async () => true
  f.rows[1].role = 'ceo'
  assert.ok((await f.act('inspect')).error)
  f.rows[1].companyId = id
  assert.ok((await f.act('inspect')).error)
  assert.equal(f.changes, 0)
})
test('reject stale preview, wrong actor, default, failed probe, missing confirmation', async () => {
  const f = fixture()
  assert.ok((await f.act('preview', { profile: 'default' })).error)
  const { ticket } = await f.act('preview')
  assert.ok((await f.act('confirm', { ticket })).error)
  assert.ok(
    (
      await f.act(
        'confirm',
        { ticket, confirm: true },
        { ...context, actor: { ...context.actor, userId: 'different' } },
      )
    ).error,
  )
  f.client.instructions = async () => ({
    companyId,
    agentId: id,
    path: 'AGENTS.md',
    content: 'changed',
  })
  assert.ok((await f.act('confirm', { ticket, confirm: true })).error)
  assert.equal(f.changes, 0)
  f.client.probe = async () => ({ ready: true })
  assert.ok((await f.act('preview')).error)
})
test('unconfirmed result never opens gate; already linked requires independent live check', async () => {
  const f = fixture()
  const p = await f.act('preview')
  f.client.transition = async () => ({ verified: true })
  assert.ok((await f.act('confirm', { ticket: p.ticket, confirm: true })).error)
  assert.equal(await f.check(), false)
  const g = fixture()
  await migrate(g)
  g.client.plan = async () => {
    throw Error('secret')
  }
  const linked = await g.act('inspect')
  assert.equal(linked.linked, undefined)
  assert.deepEqual((await g.raw('existing')).profiles, [profile])
  const preview = await g.act('preview')
  assert.equal(preview.kind, 'linked')
  assert.equal((await g.act('confirm', { ticket: preview.ticket, confirm: true })).verified, true)
  assert.equal(g.changes, 1)
  g.client.probe = async () => {
    throw Error('secret')
  }
  assert.equal(await g.check(), false)
})
test('approved handoff requires a different, live successor and a single CEO', async () => {
  const f = fixture()
  const gateway = 'https://gateway.example/p/direcao'
  const plan = {
    kind: 'handoff',
    target: companyId,
    gateway,
    revision: '2',
    switchUnavailable: true,
  }
  f.client.plan = async () => plan
  assert.ok((await f.act('preview')).error)
  plan.approved = true
  assert.ok((await f.act('preview')).error)
  Object.assign(f.rows[1], {
    adapterType: 'hermes_gateway',
    adapterConfig: { apiBaseUrl: gateway },
  })
  const switchAgent = f.client.transition
  f.client.transition = async (s) => {
    const result = await switchAgent(s)
    f.agent.role = 'advisor'
    Object.assign(f.rows[1], {
      role: 'ceo',
      adapterType: 'hermes_gateway',
      adapterConfig: { apiBaseUrl: gateway },
    })
    return result
  }
  await migrate(f)
  assert.equal(await f.check(), true)
  f.agent.role = 'ceo'
  assert.equal(await f.check(), false)
})
test('isolated creation requires explicit interaction; disables default credentials and channels', async (t) => {
  const f = fixture()
  const ctx = { config: { get: async () => f.cfg }, secrets: { resolve: async () => 'test-only' } }
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls++
    assert.equal(url, 'https://dashboard.example/api/profiles')
    assert.equal(init.redirect, 'error')
    assert.deepEqual(JSON.parse(init.body), {
      name: profile,
      clone_from_default: false,
      clone_all: false,
      clone_channels: false,
      mirror_credentials: false,
      share_auth: false,
      no_skills: true,
    })
    return Response.json({ ok: true, name: profile, path: 'private' })
  })
  f.client.create = ({ companyId, tenant, origin, connectionId, profile }) =>
    createIsolatedProfile(ctx, { companyId, tenant, origin, connectionId }, profile)
  assert.ok((await f.act('create')).error)
  assert.equal(calls, 0)
  assert.deepEqual(await f.act('create', { confirm: true }), { created: profile })
  assert.ok((await f.act('create', { confirm: true })).error)
  assert.equal(calls, 1)
  assert.equal(await f.check(), false)
})
test('uncertain profile creation survives cancellation without replay or activation', async () => {
  const f = fixture()
  let writes = 0
  f.client.create = async () => {
    writes++
    throw Error('bridge timeout')
  }
  assert.match((await f.act('create', { confirm: true })).error, /não repita/i)
  await f.raw('cancel')
  assert.ok((await f.act('create', { confirm: true })).error)
  assert.equal(writes, 1)
  assert.equal(await f.check(), false)
})
test('bundle read validates company and never returns paths or extra metadata', async () => {
  const scope = { source: id, companyId }
  const file = { path: 'AGENTS.md', content: 'policy', extra: 'private' }
  const bundle = { agentId: id, companyId, files: [file] }
  const get = async (path) => (path.endsWith('/file?path=AGENTS.md') ? file : bundle)
  assert.deepEqual(await readLeadershipFile(get, scope), {
    agentId: id,
    companyId,
    path: file.path,
    content: file.content,
  })
  bundle.companyId = id
  await assert.rejects(readLeadershipFile(get, scope))
})
test('missing authority, partial transition, secret-like text and foreign probes fail closed', async () => {
  const f = fixture()
  delete f.client.authorize
  assert.ok((await f.act('inspect')).error)
  const g = fixture()
  g.client.instructions = async () => ({
    companyId,
    agentId: id,
    path: 'AGENTS.md',
    content: 'token=private',
  })
  assert.ok((await g.act('preview')).error)
  const h = fixture()
  const { ticket } = await h.act('preview')
  const change = h.client.transition
  h.client.transition = async (s) => {
    await change(s)
    throw Error('private')
  }
  assert.doesNotMatch(JSON.stringify(await h.act('confirm', { ticket, confirm: true })), /private/)
  assert.ok((await h.act('preview')).error)
  assert.equal(await h.check(), false)
  const k = fixture()
  await migrate(k)
  const probe = k.client.probe
  k.client.probe = async (s) => ({ ...(await probe(s)), tenant: 'other' })
  assert.equal(await k.check(), false)
})
