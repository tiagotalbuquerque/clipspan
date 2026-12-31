import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { applyInstructions } from '../src/instructions.js'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { hermes } from '../src/hermes.js'

test('native authenticated disposable Hermes dashboard', { timeout: 90000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'clipspan-'))
  const profile = join(home, '.hermes', 'profiles', 'example-agent')
  await mkdir(profile, { recursive: true })
  await writeFile(join(profile, 'config.yaml'), '{}\n')
  await writeFile(join(profile, 'SOUL.md'), 'Local rules\n')
  const token = randomBytes(32).toString('hex')
  const server = spawn(
    process.env.HERMES_PYTHON || 'python',
    [
      '-m',
      'hermes_cli.main',
      'dashboard',
      '--isolated',
      '--host',
      '127.0.0.1',
      '--port',
      '0',
      '--skip-build',
      '--no-open',
    ],
    {
      cwd: home,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: home,
        HERMES_HOME: join(home, '.hermes'),
        HERMES_DASHBOARD_SESSION_TOKEN: token,
        HERMES_KANBAN_DISPATCH_IN_GATEWAY: '0',
        PYTHONDONTWRITEBYTECODE: '1',
        PYTHONUNBUFFERED: '1',
      },
    },
  )
  const closed = once(server, 'close').catch(() => {})
  t.after(async () => {
    server.kill()
    const timer = setTimeout(() => server.kill('SIGKILL'), 5000)
    await closed
    clearTimeout(timer)
    await rm(home, { recursive: true, force: true })
  })
  const port = await new Promise((resolve, reject) => {
    let output = ''
    const timer = setTimeout(() => reject(new Error('Dashboard startup timeout')), 45000)
    server.once('close', () => {
      clearTimeout(timer)
      reject(new Error('Dashboard exited before startup'))
    })
    server.once('error', reject)
    for (const stream of [server.stdout, server.stderr])
      stream.on('data', (chunk) => {
        output = (output + chunk).slice(-4096)
        const match = /HERMES_DASHBOARD_READY port=(\d+)\s/.exec(output)
        if (match) {
          clearTimeout(timer)
          resolve(match[1])
        }
      })
  })
  const config = {
    baseUrl: `http://127.0.0.1:${port}`,
    token,
    board: 'paperclip',
    tenant: 'org-one',
  }
  await t.test('real Hermes profile: import once without changing local rules', async () => {
    const companyId = randomUUID(),
      source = randomUUID(),
      target = randomUUID(),
      nonce = randomUUID()
    const content = '# Example agent\nLocal integration test only.'
    const instructions = {
      companyId,
      source,
      target,
      nonce,
      profile: 'example-agent',
      digest: createHash('sha256').update(content).digest('hex'),
    }
    const cfg = {
      enabled: false,
      instructions,
      baseUrl: config.baseUrl,
      token: { type: 'secret_ref', secretId: randomUUID() },
    }
    const ctx = {
      config: { get: async () => cfg },
      agents: {
        get: async (id) => ({
          id,
          companyId,
          adapterType: id === target ? 'hermes_gateway' : 'codex_local',
          adapterConfig: { apiBaseUrl: 'http://127.0.0.1:8642/p/example-agent' },
        }),
      },
      secrets: { resolve: async () => token },
      state: { get: async () => null, set: async () => {} },
    }
    const result = await applyInstructions(
      ctx,
      { companyId, nonce, content },
      { companyId, actor: { companyId, type: 'user', userId: 'operator' } },
    )
    assert.equal(result.status, 'applied')
    const actual = await readFile(join(profile, 'SOUL.md'), 'utf8')
    assert.ok(actual.startsWith('Local rules\n') && actual.includes(content))
    // Let Node process HTTP keep-alive expiry while Python imports Hermes.
    const { stdout: loaded } = await promisify(execFile)(
      process.env.HERMES_PYTHON || 'python',
      [
        '-c',
        'from pathlib import Path; import sys; from agent.prompt_builder import load_soul_md; print(load_soul_md(home_override=Path(sys.argv[1])))',
        profile,
      ],
      {
        cwd: home,
        encoding: 'utf8',
        timeout: 30000,
        env: { HOME: home, HERMES_HOME: profile, TMPDIR: home, PATH: process.env.PATH },
      },
    )
    assert.ok(loaded.includes('Local rules') && loaded.includes(content))
  })
  const a = hermes(config),
    b = hermes({ ...config, tenant: 'org-two' })
  await assert.rejects(hermes({ ...config, token: 'wrong' }).ensureBoard(), /401|403/)
  await assert.rejects(a.list(), /404/)
  await a.ensureBoard()
  await b.ensureBoard()
  assert.deepEqual(await a.list(), [])
  const fields = { title: 'Native integration', body: 'full body', priority: 2, status: 'todo' }
  const first = await a.create(fields, 'org-one:1')
  assert.deepEqual(first, { ...fields, id: first.id, assignee: null, tenant: config.tenant })
  assert.equal((await a.create(fields, 'org-one:1')).id, first.id)
  assert.deepEqual(await b.list(), [])
  assert.deepEqual(await b.tenants(), ['org-one'])
  await assert.rejects(b.update(first.id, { title: 'foreign' }), /scope/)
  const edited = await a.update(first.id, {
    title: 'edited',
    body: 'changed',
    priority: 3,
    status: 'done',
  })
  assert.deepEqual(edited, {
    ...first,
    title: 'edited',
    body: 'changed',
    priority: 3,
    status: 'done',
  })
  assert.deepEqual(await a.list(), [edited])
  await a.update(first.id, { status: 'archived' })
  assert.equal((await a.list())[0].status, 'archived')
})