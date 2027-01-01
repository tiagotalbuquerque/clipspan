// Run with Node 24 from the repository. Never reuse a running Paperclip.
import { mkdtemp, mkdir, cp, writeFile, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
const migration = process.argv.includes('--migration')
const standard = process.argv.includes('--standard')
const relay = process.argv.includes('--docker-worker') || process.argv.includes('--stdio-worker')
if (relay) assert(standard && process.argv.includes('--codex'))
const authenticated = migration || standard || process.argv.includes('--local-group')

if (!process.argv.includes('--child')) {
  const dir = await mkdtemp(resolve('.qa-local/z'))
  try {
    if (standard) {
      assert(!migration && !process.argv.includes('--local-group'))
      const { execFileSync } = await import('node:child_process')
      execFileSync('tar', [
        '-xzf',
        resolve(process.env.CLIPSPAN_TEST_PACKAGE || '.qa-local/standard.tgz'),
        '-C',
        dir,
        '--strip-components=1',
      ])
      if (relay) {
        const { prepare } = await import('./worker-relay.mjs')
        await prepare(dir, process.argv.includes('--docker-worker') ? process.env.CLIPSPAN_IMAGE : null)
      }
    } else
      for (const f of ['dist', 'companion', 'package.json'])
        await cp(f, join(dir, f), { recursive: true })
    if (migration) await (await import('./migration.mjs')).buildLab(dir)
    const p = spawn(process.execPath, [process.argv[1], '--child', ...process.argv.slice(2)], {
      stdio: 'inherit',
      env: {
        HOME: dir,
        TMPDIR: dir,
        PAPERCLIP_HOME: join(dir, '.paperclip'),
        PLAYWRIGHT_BROWSERS_PATH: join(process.env.HOME, '.cache/ms-playwright'),
        HOST: '127.0.0.1',
        PORT: '43179',
        PATH: process.env.PATH,
        SERVE_UI: 'false',
        ...(authenticated
          ? {
              PAPERCLIP_DEPLOYMENT_MODE: 'authenticated',
              BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
              PAPERCLIP_AGENT_JWT_SECRET: randomBytes(32).toString('hex'),
            }
          : {}),
        HEARTBEAT_SCHEDULER_ENABLED: 'false',
        PYTHONDONTWRITEBYTECODE: '1',
        HERMES_PYTHON: process.env.HERMES_PYTHON || 'python',
      },
    })
    const [code] = await once(p, 'close')
    assert.equal(code, 0)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 })
  }
} else {
  const dir = process.env.HOME
  assert.ok(
    dir.startsWith(resolve('.qa-local/z')) &&
      process.env.PAPERCLIP_HOME === join(dir, '.paperclip') &&
      !process.env.DATABASE_URL,
  )
  const { startServer } =
    await import('../.qa-local/pc/node_modules/@paperclipai/server/dist/index.js')
  const app = await startServer(),
    children = []
  let code = 1
  let lab
  try {
    const base = `http://127.0.0.1:${app.listenPort}/api/`
    if (standard) lab = await (await import('./standard.mjs')).browserSession(app, base)
    else if (authenticated) lab = await (await import('./migration.mjs')).startLab(app, dir, base)
    async function api(path, body, method = body ? 'POST' : 'GET') {
      if (standard) return lab.api(path, body, method)
      const r = await fetch(base + path, {
        signal: AbortSignal.timeout(80000),
        method,
        redirect: 'error',
        headers: {
          Origin: new URL(base).origin,
          'Content-Type': 'application/json',
          ...lab?.headers,
        },
        body: JSON.stringify(body),
      })
      const data = await r.json()
      if (!r.ok) throw Error(`${path.split('/').at(-1)}: ${r.status} ${data.error}`)
      return data
    }
    const profile = join(dir, '.hermes/profiles/demo')
    const existingHome = standard ? join(dir, '.hermes/profiles', 'peer-' + randomBytes(6).toString('hex')) : profile
    await mkdir(existingHome, { recursive: true, mode: 0o700 })
    await writeFile(join(existingHome, 'config.yaml'), '{}\n')
    if (standard) await writeFile(join(existingHome, 'SOUL.md'), 'Perfil externo intacto')
    const key = randomBytes(32).toString('hex')
    const dashboard = randomBytes(32).toString('hex')
    async function launch(file, ...args) {
      const local = file.endsWith('.js')
      const p = spawn(
        local ? process.execPath : process.env.HERMES_PYTHON,
        local ? [file, ...args] : ['-u', file, ...args],
        {
          cwd: dir,
          stdio: ['ignore', 'pipe', 'pipe'],
          env: {
            HOME: dir,
            HERMES_HOME: file === '-m' || file.endsWith('create.py') ? join(dir, '.hermes') : profile,
            TMPDIR: dir,
            PATH: process.env.PATH,
            ...(local
              ? { HERMES_PYTHON: process.env.HERMES_PYTHON }
              : file === '-m'
                ? {
                    HERMES_DASHBOARD_SESSION_TOKEN: dashboard,
                    HERMES_KANBAN_DISPATCH_IN_GATEWAY: '0',
                  }
                : file.endsWith('create.py') ? {} : { API_SERVER_KEY: key }),
            PYTHONDONTWRITEBYTECODE: '1',
          },
        },
      )
      children.push(p)
      return new Promise((ok, no) => {
        const timer = setTimeout(() => no(Error('startup timeout')), 45000)
        p.once('close', () => {
          clearTimeout(timer)
          no(Error('startup failed'))
        })
        for (const stream of [p.stdout, p.stderr])
          stream.on('data', (s) => {
            const m = (file === '-m' ? /HERMES_DASHBOARD_READY port=(\d+)\s/ : /READY (\S+)/).exec(
              String(s),
            )
            if (m) {
              clearTimeout(timer)
              ok(m[1])
            }
          })
      })
    }
    async function freePort() {
      const socket = (await import('node:net')).createServer().listen(0, '127.0.0.1')
      await once(socket, 'listening')
      const port = socket.address().port
      socket.close()
      return String(port)
    }
    const port = standard ? await freePort() : await launch(resolve('integration/native_gateway.py'))
    const gateway = `http://127.0.0.1:${port}/p/demo`
    const { id: companyId } = await api('companies', {
      name: 'Disposable Demo',
      requireBoardApprovalForNewAgents: false,
    })
    const { id } = await api('plugins/install', { packageName: dir, isLocalPath: true })
    const { id: isolated } = await api('companies', { name: 'Studio Test' })
    if (authenticated) {
      assert.equal((await api('cli-auth/me')).isInstanceAdmin, true)
      const visible = (await api('companies?scope=accessible')).map((c) => c.id)
      assert.ok(visible.includes(companyId) && visible.includes(isolated))
      console.log('PASS authenticated administrator sees both fixtures')
    }
    const localAction = async (key) =>
      (await api(`plugins/${id}/bridge/action`, { key, companyId: isolated, params: {} })).data
    await launch(join(dir, 'dist/connect.js'), isolated, 'Studio', '--approve')
    const { offer, leadership } = await localAction('setup-status')
    assert.equal(leadership, migration)
    assert.equal(offer?.tenant, 'Studio')
    const proposed = {
      baseUrl: offer.origin,
      localGrant: offer.grant,
      authorizedGroups: ['Studio'],
      enabled: false,
      dryRun: true,
      companies: [{ companyId: isolated, tenant: 'Studio', mode: 'off' }],
    }
    await api(`plugins/${id}/config`, { companyId: isolated, configJson: proposed })
    assert.deepEqual((await api(`plugins/${id}/config?companyId=${isolated}`)).configJson, proposed)
    assert.deepEqual(await localAction('discover-tenants'), { tenants: ['Studio'] })
    console.log(
      'PASS real isolated group: credential-free setup, admin readback, discovery before leadership',
    )
    const config = `plugins/${id}/config`
    const action = async (key, params = {}) =>
      (await api(`plugins/${id}/bridge/action`, { key, companyId, params })).data
    const save = async (configJson) => {
      await api(config, { companyId, configJson })
      const actual = (await api(config + '?companyId=' + companyId)).configJson
      assert.equal(actual.linkApproval, configJson.linkApproval)
    }
    await save({ enabled: false, authorizedGroups: ['Design'], linkApproval: 'a'.repeat(64) })
    assert.deepEqual(await action('setup-status'), { leadership: migration, groups: true })
    console.log('PASS real Paperclip: install, scoped admin write, readback, worker')
    async function secret(name, value) {
      const s = await api(`companies/${companyId}/secrets`, { name, value })
      return { type: 'secret_ref', secretId: s.id, version: 'latest' }
    }
    const apiKey = await secret('demo_gateway', key)
    const token = await secret('demo_dashboard', dashboard)
    const panel = await launch(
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
    )
    const codex = standard && process.argv.includes('--codex')
    let agent = await api(`companies/${companyId}/agents`, {
      name: 'Demo',
      role: 'ceo',
      adapterType: migration || standard ? 'process' : 'hermes_gateway',
      adapterConfig:
        migration || standard ? { command: '/usr/bin/true' } : { apiBaseUrl: gateway, apiKey },
    })
    for (let i = 0; i < 12 && agent.status === 'paused'; i++) {
      await wait(1000)
      agent = await api('agents/' + agent.id)
    }
    console.log('Agent state', agent.status, agent.pauseReason, agent.lifecycleState)
    assert.equal(agent.lifecycleState, 'ready')
    // Exercise an existing CEO, not Codex onboarding or a live inference probe.
    if (codex) {
      const desiredSkills = ['owner/repo/example-skill', 'a/repo/second', 'owner/repo/first',
        'org/other/tool', 'org/other/alpha', 'owner/repo/last']
      await api('agents/' + agent.id, {
        adapterType: 'codex_local',
        adapterConfig: {
          model: 'gpt-5', modelReasoningEffort: 'high', cwd: dir, timeoutSec: 60, search: false,
          fastMode: true, paperclipSkillSync: { desiredSkills },
        },
      }, 'PATCH')
      agent = await api('agents/' + agent.id)
      assert.equal(agent.adapterType, 'codex_local')
      assert.equal(agent.adapterConfig.fastMode, true)
      assert.deepEqual(agent.adapterConfig.paperclipSkillSync, { desiredSkills })
      assert.equal(agent.lifecycleState, 'ready')
      console.log('PASS existing codex_local CEO via native configuration')
    }
    const cfg = {
      enabled: false,
      authorizedGroups: ['Design'],
      token,
      baseUrl: `http://127.0.0.1:${panel}`,
      companies: [{ companyId, tenant: 'Design', mode: 'off' }],
    }
    if (!relay) {
      await save(cfg)
      assert.deepEqual(await action('discover-tenants'), { tenants: [] })
      console.log('PASS scoped secret resolved by Paperclip and accepted by disposable Hermes dashboard')
    }
    if (process.argv.includes('--local-group') || standard) {
      // Reset only the disposable fixture before testing the alternate transport.
      await save({ enabled: false, authorizedGroups: ['Design'] })
      await launch(join(dir, 'dist/connect.js'), companyId, 'Design', '--approve')
      const local = (await action('setup-status')).offer
      assert.equal(local.tenant, 'Design')
      assert.notEqual(local.grant, offer.grant)
      delete cfg.token
      cfg.baseUrl = local.origin
      cfg.localGrant = local.grant
      await save(cfg)
      assert.deepEqual(await action('discover-tenants'), { tenants: ['Design'] })
      console.log(
        'PASS distinct company grants; handoff to linked leadership without dashboard key',
      )
    }
    const pair = () => launch(
      join(dir, 'companion/pair.py'),
      companyId,
      'Design',
      agent.id,
      cfg.baseUrl,
      gateway,
      ...(standard ? ['--switch-user', lab.user, '--agents-sha256', lab.digest] : []),
      '--approve',
    )
    if (standard) {
      await lab.run({
        existingHome,
        async authorize(name) {
          await launch(join(dir, 'companion/create.py'), companyId, 'Design', agent.id,
            cfg.baseUrl, gateway.replace('/p/demo', '/p/' + name), lab.user, lab.digest, '--approve')
          const child = children.at(-1)
          return async () => {
            if (child.exitCode === null && !child.signalCode) {
              const done = once(child, 'close')
              child.kill()
              await done
            }
          }
        },
        async startPair() {
          assert.equal(await launch(resolve('integration/native_gateway.py'), port), port)
          await pair()
        },
        api,
        action,
        companyId,
        agent,
        gateway,
        apiKey,
        cfg,
        profile,
        config,
        isolated,
        id,
        save,
        dir,
      })
    } else if (migration) {
      await pair()
      await lab.run({ api, action, companyId, agent, gateway, apiKey, cfg, profile, config })
    } else {
      await pair()
      assert.equal((await action('setup-status')).leadership, true)
      const step = async (op, extra = {}) => {
        const r = await action('leadership', { op, profile: 'demo', ...extra })
        if (r.error) throw Error(op + ': ' + r.error)
        return r
      }
      assert.equal((await step('inspect')).linked, undefined)
      assert.deepEqual((await step('existing')).profiles, ['demo'])
      const plan = await step('preview')
      assert.match(plan.approval, /^[a-f0-9]{64}$/)
      const approved = { ...cfg, linkApproval: plan.approval }
      const active = {
        ...approved,
        enabled: true,
        dryRun: false,
        companies: [{ companyId, tenant: 'Design', mode: 'observe' }],
      }
      const jobs = `plugins/${id}/jobs`
      const [job] = await api(jobs)
      const trigger = async () => {
        const { runId } = await api(`${jobs}/${job.id}/trigger`, {})
        for (let i = 0; i < 100; i++) {
          await wait(400)
          const run = (await api(`${jobs}/${job.id}/runs`)).find((r) => r.id === runId)
          if (run && !['pending', 'queued', 'running'].includes(run.status)) {
            assert.equal(run.status, 'succeeded')
            return
          }
        }
        throw Error('Job completion not observed')
      }
      const other = async () =>
        (
          await api(`plugins/${id}/bridge/action`, {
            key: 'leadership',
            companyId: isolated,
            params: { op: 'confirm', profile: 'demo', ticket: plan.ticket, confirm: true },
          })
        ).data
      const panelClient = (await import('../src/hermes.js')).hermes({
        baseUrl: `http://127.0.0.1:${panel}`,
        tenant: 'Design',
        board: 'paperclip',
        token: dashboard,
      })
      const board = cfg.localGrant
        ? (await import('../src/group.js')).groupClient(dir, companyId, cfg, 'Design')
        : panelClient
      const issue = await api(`companies/${companyId}/issues`, {
        title: 'Teste Alfa',
        status: 'backlog',
      })
      await api(`companies/${isolated}/issues`, { title: 'Somente Beta', status: 'backlog' })
      await save(active)
      await trigger()
      assert.equal(await board.exists(), false)
      await save(approved)
      assert.ok((await other()).error)
      assert.equal((await step('confirm', { ticket: plan.ticket, confirm: true })).verified, true)
      await save({ ...active, dryRun: true })
      await trigger()
      assert.equal(await board.exists(), false)
      await save(active)
      await trigger()
      const cards = await board.list()
      assert.deepEqual(
        cards.map((c) => c.title),
        ['Teste Alfa'],
      )
      assert.equal(cards[0].assignee, null)
      await trigger()
      assert.deepEqual(await board.list(), cards)
      if (cfg.localGrant) assert.equal(await panelClient.exists(), false)
      console.log(
        'PASS blocked before confirmation, cross-company refusal, preview, one unassigned card, repeat',
      )
      await save(cfg)
      await api(`issues/${issue.id}`, { title: 'Pausada' }, 'PATCH')
      await save({ ...active, linkApproval: undefined })
      await trigger()
      assert.deepEqual(await board.list(), cards)
      await save(cfg)
      console.log('PASS real linked review, consent, confirmation, removal and blocked update')
      if (cfg.localGrant) {
        for (const p of children.slice(-2).reverse()) {
          const end = once(p, 'close')
          p.kill()
          await end
        }
        await launch(join(dir, 'dist/connect.js'), companyId, 'Design', '--approve')
        const renewed = (await action('setup-status')).offer
        assert.notEqual(renewed.grant, cfg.localGrant)
        await assert.rejects(board.list())
        const fresh = { ...cfg, localGrant: renewed.grant, baseUrl: renewed.origin }
        await save(fresh)
        const reopened = (await import('../src/group.js')).groupClient(
          dir,
          companyId,
          fresh,
          'Design',
        )
        assert.deepEqual(await reopened.list(), cards)
        await save({ ...active, localGrant: renewed.grant, baseUrl: renewed.origin })
        await trigger()
        assert.deepEqual(await reopened.list(), cards)
        await save(fresh)
        console.log(
          'PASS separate panel, restart preserves card, old grant and previous approval unusable',
        )
      }
    }
    code = 0
  } catch (e) {
    console.error('FAIL', e.message, e.stack?.split('\n').filter(l => l.includes('integration/')).join(' '))
  } finally {
    for (const p of children.reverse())
      if (p.exitCode === null && !p.signalCode) {
        const end = once(p, 'close')
        p.kill()
        const timer = setTimeout(() => p.kill('SIGKILL'), 5000)
        await end
        clearTimeout(timer)
      }
    await lab?.close()
    await app.shutdown()
    process.exit(code)
  }
}
