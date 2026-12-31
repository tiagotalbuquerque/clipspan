import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm, copyFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID, randomBytes } from 'node:crypto'
import { createTestHarness } from '@paperclipai/plugin-sdk/testing'
import manifest from '../src/manifest.js'
import { makePlugin } from '../src/worker.js'

test(
  'native Hermes profile proof + Paperclip eligibility and company consent',
  { timeout: 100000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'cs-'))
    const dir = join(home, '.hermes/profiles/demo')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'config.yaml'), '{}\n')
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      HERMES_HOME: dir,
      TMPDIR: home,
      PYTHONDONTWRITEBYTECODE: '1',
      API_SERVER_KEY: randomBytes(32).toString('hex'),
    }
    const children = []
    t.after(async () => {
      for (const p of children.reverse())
        if (p.exitCode === null && !p.signalCode) {
          const end = once(p, 'close')
          p.kill()
          const timer = setTimeout(() => p.kill('SIGKILL'), 5000)
          await end
          clearTimeout(timer)
        }
      await rm(home, { recursive: true, force: true })
    })
    async function launch(path, ...args) {
      const p = spawn(process.env.HERMES_PYTHON || 'python', ['-u', resolve(path), ...args], {
        env,
        cwd: home,
        stdio: ['ignore', 'pipe', 'inherit'],
      })
      children.push(p)
      return new Promise((ok, no) => {
        let out = ''
        const timer = setTimeout(() => no(Error(`Startup timeout: ${path}`)), 45000)
        p.on('close', () => { clearTimeout(timer); no(Error(path)) })
        p.stdout.on('data', (s) => {
          out = (out + s).slice(-512)
          const m = /READY (\S+)\s/.exec(out)
          if (m) { clearTimeout(timer); ok(m[1]) }
        })
      })
    }
    const port = await launch('integration/native_gateway.py')
    const companyId = randomUUID(),
      id = randomUUID(),
      gateway = `http://127.0.0.1:${port}/p/demo`
    const cfg = {
      baseUrl: 'https://panel.invalid',
      authorizedGroups: ['Design'],
      token: { type: 'secret_ref', secretId: randomUUID() },
      companies: [{ companyId, tenant: 'Design', mode: 'off' }],
      enabled: false,
    }
    const h = createTestHarness({ manifest, config: cfg })
    const agent = {
      id,
      companyId,
      role: 'ceo',
      status: 'idle',
      reportsTo: null,
      adapterType: 'hermes_gateway',
      lifecycleState: 'ready',
      adapterConfig: {
        apiBaseUrl: gateway,
        apiKey: { type: 'secret_ref', secretId: randomUUID() },
      },
    }
    h.ctx.companies.list = async ({ offset }) => (offset ? [] : [{ id: companyId }])
    h.ctx.agents.list = async ({ offset }) => (offset ? [] : [agent])
    h.ctx.config.get = async () => structuredClone(cfg)
    await makePlugin({ pairHome: home }).definition.setup(h.ctx)
    const call = (op, extra = {}, userId = 'operator') =>
      h.performAction(
        'leadership',
        { companyId, op, profile: 'demo', ...extra },
        { companyId, actor: { companyId, type: 'user', userId } },
      )
    assert.ok((await call('inspect')).error)
    await mkdir(join(home, 'companion'))
    const companion = join(home, 'companion/pair.py')
    await copyFile('companion/pair.py', companion)
    await launch(companion, companyId, 'Design', id, cfg.baseUrl, gateway, '--approve')
    assert.equal((await call('inspect')).linked, undefined)
    assert.deepEqual((await call('existing')).profiles, ['demo'])
    agent.lifecycleState = 'verifying'
    assert.ok((await call('preview')).error)
    agent.lifecycleState = 'ready'
    agent.reportsTo = randomUUID()
    assert.ok((await call('preview')).error)
    agent.reportsTo = null
    const plan = await call('preview')
    assert.match(plan.approval, /^[a-f0-9]{64}$/)
    const confirm = { ticket: plan.ticket, confirm: true, approval: plan.approval }
    assert.ok((await call('confirm', confirm)).error)
    await call('existing')
    const next = await call('preview')
    cfg.linkApproval = next.approval
    confirm.ticket = next.ticket
    assert.ok((await call('confirm', confirm, 'other')).error)
    assert.deepEqual(await call('confirm', confirm), { verified: true })
    assert.ok((await call('confirm', confirm)).error)
    cfg.enabled = true
    cfg.companies[0].mode = 'observe'
    let attempts = 0
    h.ctx.secrets.resolve = async () => {
      attempts++
      throw Error('stop at board boundary')
    }
    await h.runJob('sync', { trigger: 'manual' })
    assert.equal(attempts, 1)
    delete cfg.linkApproval
    await h.runJob('sync', { trigger: 'manual' })
    assert.equal(attempts, 1)
    cfg.linkApproval = next.approval
    children[0].kill()
    await once(children[0], 'close')
    await h.runJob('sync', { trigger: 'manual' })
    assert.equal(attempts, 1)
  },
)
