// Disposable platform extension. Not part of the package or a supported Paperclip API.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile, realpath, writeFile, link, rename, unlink, chmod } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { build } from 'esbuild'
import { getAgentWorkEligibility } from '@paperclipai/shared'
import { challenge } from '../src/local-authority.js'
import { readLeadershipFile } from '../src/leadership.js'
import { mergeSoul } from '../src/instructions.js'
const sha = (s) => createHash('sha256').update(s).digest('hex')
const random = () => randomBytes(32).toString('hex')
const check = (ok, where) => {
  if (!ok) throw Error(where)
}
export async function buildLab(dir) {
  const source = await readFile('src/worker.js', 'utf8')
  const contents =
    "import {leadership} from '../integration/lab-client.js'\n" +
    source.replace(
      'const local = localAuthority(ctx, deps?.pairHome)',
      'const local = {...leadership(ctx),available:async()=>true}',
    )
  await build({
    stdin: { contents, resolveDir: resolve('src') },
    platform: 'node',
    target: 'node24',
    bundle: true,
    format: 'esm',
    outfile: join(dir, 'dist/worker.js'),
    banner: {
      js: `import {createRequire as makeRequire} from 'node:module';const require=makeRequire(import.meta.url);`,
    },
  })
}
export async function startLab(app, dir, base) {
  assert.equal(app.host, '127.0.0.1')
  assert.equal(base, `http://127.0.0.1:${app.listenPort}/api/`)
  assert(
    dir.startsWith(resolve('.qa-local/z')) && process.env.HOME === dir && !process.env.DATABASE_URL,
  )
  assert(['localhost', '127.0.0.1'].includes(new URL(app.databaseUrl).hostname))
  const { default: pg } = await import('../.qa-local/pc/node_modules/pg/lib/index.js')
  const db = new pg.Client({ connectionString: app.databaseUrl })
  await db.connect()
  const rows = async (sql, args) => (await db.query(sql, args)).rows
  assert(
    (await realpath((await rows('show data_directory'))[0].data_directory)).startsWith(dir + '/'),
  )
  const login = { email: 'admin@example.test', password: random() }
  async function auth(path, body) {
    const res = await fetch(base + 'auth/' + path, {
      method: 'POST',
      headers: { Origin: new URL(base).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
    })
    check(res.ok, 'login')
    return {
      cookie: res.headers
        .getSetCookie()
        .map((v) => v.split(';')[0])
        .join('; '),
      user: (await res.json()).user,
    }
  }
  const { user } = await auth('sign-up/email', { ...login, name: 'Synthetic' })
  await rows('insert into instance_user_roles(user_id) values($1) on conflict do nothing', [
    user.id,
  ])
  const { cookie } = await auth('sign-in/email', login)
  const { createDb } = await import('../.qa-local/pc/node_modules/@paperclipai/db/dist/client.js')
  const { accessService } =
    await import('../.qa-local/pc/node_modules/@paperclipai/server/dist/services/access.js')
  const access = accessService(createDb(app.databaseUrl))
  const server = createServer()
  return {
    headers: { cookie },
    async close() {
      server.close()
      await db.end()
    },
    async run({ api, action, companyId, agent, gateway, apiKey, cfg, profile, config }) {
      const id = agent.id,
        soul = join(profile, 'SOUL.md'),
        initial = 'Regra local sintética.\n',
        content = 'Revisar decisões com o conselho.'
      const filePath = `agents/${id}/instructions-bundle/file`
      await api(filePath, { path: 'AGENTS.md', content, baseRevisionId: null }, 'PUT')
      assert.equal(await realpath(soul), join(dir, '.hermes/profiles/demo/SOUL.md'))
      await writeFile(soul, initial, { mode: 0o600 })
      const read = () => readFile(soul, 'utf8')
      const instructions = () =>
        readLeadershipFile((path) => api(path.slice(5)), { source: id, companyId })
      assert.equal((await instructions()).content, content)
      async function admin() {
        const me = await api('cli-auth/me')
        const session = await api('auth/get-session')
        check(
          session.user.id === user.id &&
            me.isInstanceAdmin &&
            (await api('companies?scope=accessible')).some((c) => c.id === companyId),
          'admin',
        )
        assert.deepEqual((await api(config + '?companyId=' + companyId)).configJson, cfg)
        const decision = await access.decide({
          actor: {
            type: 'board',
            source: 'session',
            userId: session.user.id,
            isInstanceAdmin: me.isInstanceAdmin,
            companyIds: me.companyIds,
          },
          action: 'agent_config:update',
          resource: { type: 'agent', companyId, agentId: id },
        })
        check(decision.allowed === true, 'agent_config:update')
        return session.user.id
      }
      await admin()
      console.log('PASS authenticated disposable administrator and managed AGENTS.md')
      await rows(
        `create table lab_reviews(ticket uuid primary key, requester text not null, approver text, scope jsonb not null, status text not null, expires bigint not null, created_at timestamptz default now())`,
      )
      const { resolveManagedInstructionsRoot } =
        await import('../.qa-local/pc/node_modules/@paperclipai/server/dist/services/agent-instructions.js')
      const entry = await realpath(
        join(resolveManagedInstructionsRoot(await api('agents/' + id)), 'AGENTS.md'),
      )
      check(entry.startsWith(dir + '/'), 'invalid managed path')
      const snapshot = async () => {
        const agents = await rows(
          `select a.*,a.xmin::text as version from agents a where a.company_id=$1 and a.id=$2`,
          [companyId, id],
        )
        const a = agents[0]
        check(a?.role === 'ceo' && a.status === 'idle' && a.lifecycle_state === 'ready', 'revision')
        // The HTTP reader also takes FOR UPDATE. Read the managed copy under our own lock.
        a.revision_id = sha(await readFile(entry))
        check(a.revision_id === sha(content), 'file revision')
        return a
      }
      const before = await snapshot()
      const proposed = { ...before.adapter_config, apiBaseUrl: gateway, apiKey }
      delete proposed.command
      const proof = async (phase) => {
        const agents = await api(`companies/${companyId}/agents`)
        const current = agents.find((a) => a.id === id)
        check(
          current?.companyId === companyId &&
            current.role === 'ceo' &&
            agents.filter((a) => a.role === 'ceo').length === 1,
          'role',
        )
        if (phase === 'live')
          check(
            current.adapterType === 'hermes_gateway' &&
              current.adapterConfig.apiBaseUrl === gateway,
            'live',
          )
        const target = { ...current, adapterType: 'hermes_gateway', adapterConfig: proposed }
        const e = getAgentWorkEligibility({
          agent: target,
          agents: agents.map((a) => (a.id === id ? target : a)),
        })
        check(e.assignable && e.invokable, 'eligibility')
        return challenge(dir, {
          companyId,
          tenant: 'Design',
          origin: cfg.baseUrl,
          target: id,
          profile: 'demo',
          gateway,
        })
      }
      const revision = async () =>
        sha(JSON.stringify([await snapshot(), proposed, await proof('preflight')]))
      const binding = (s) => ({
        companyId: s.companyId,
        tenant: s.tenant,
        origin: s.origin,
        connectionId: s.connectionId,
        source: s.source,
        target: s.target,
        profile: s.profile,
        gateway: s.gateway,
        kind: s.kind,
        revision: s.revision,
        digest: s.digest,
        old: sha(s.expectedSoul),
        next: sha(s.nextSoul),
      })
      async function approve(ticket, review) {
        const approver = await admin()
        const result = await rows(
          `update lab_reviews set approver=$1,status='approved' where ticket=$2 and scope=$3 and status='review' and expires>$4 returning ticket`,
          [approver, ticket, review, Date.now()],
        )
        check(result.length === 1, 'approval')
      }
      async function authorized(s) {
        await admin()
        const match = await rows(
          `select ticket from lab_reviews where ticket=$1 and requester=$2 and approver=$2 and scope=$3 and status='approved' and expires>$4 for update`,
          [s.ticket, user.id, binding(s), Date.now()],
        )
        return match.length === 1
      }
      let fault = false
      // All platform writes here are confined to the verified, fresh embedded DB and demo profile.
      async function transition(s) {
        const temp = soul + '.' + s.ticket,
          backup = temp + '.old'
        let moved = false,
          installed = false,
          committing = false
        await rows('begin')
        try {
          await rows(`set local lock_timeout='2s'`)
          await rows(
            'lock table agents,instance_user_roles,company_memberships in share row exclusive mode',
          )
          await rows('select id from agents where company_id=$1 and id=$2 for update', [
            companyId,
            id,
          ])
          check(
            (await authorized(s)) &&
              (await revision()) === s.revision &&
              (await snapshot()).adapter_type === 'process',
            'stale',
          )
          check(
            s.kind === 'switch' && s.target === id && s.gateway === gateway && s.profile === 'demo',
            'scope',
          )
          check(
            mergeSoul(
              s.expectedSoul,
              { companyId, source: id, target: id, profile: 'demo', digest: sha(content) },
              content,
            ) === s.nextSoul,
            'policy',
          )
          await writeFile(temp, s.nextSoul, { flag: 'wx', mode: 0o600 })
          await rename(soul, backup)
          moved = true
          check((await readFile(backup, 'utf8')) === s.expectedSoul, 'concurrent edit')
          await link(temp, soul)
          installed = true
          check((await read()) === s.nextSoul, 'readback')
          const result = await rows(
            `update agents set adapter_type='hermes_gateway',adapter_config=$1, updated_at=now() where company_id=$2 and id=$3 and adapter_type='process' and role='ceo' returning id`,
            [proposed, companyId, id],
          )
          check(
            result.length === 1 && (await snapshot()).revision_id === before.revision_id,
            'history',
          )
          if (fault) throw Error('injected rollback')
          check((await authorized(s)) && (await read()) === s.nextSoul, 'final check')
          await rows(`update lab_reviews set status='applied' where ticket=$1`, [s.ticket])
          committing = true
          await rows('commit')
        } catch (e) {
          await rows('rollback')
          if (committing) throw e
          if (installed) {
            await rename(soul, temp + '.undo')
            if ((await readFile(temp + '.undo', 'utf8')) !== s.nextSoul) {
              await link(temp + '.undo', soul)
              throw e
            }
          }
          if (moved) await link(backup, soul)
          if ((await read()) === s.expectedSoul && (await snapshot()).adapter_type === 'process')
            await rows(
              `update lab_reviews set status='rolled_back' where ticket=$1 and status='approved'`,
              [s.ticket],
            )
          throw e
        }
        await proof('live')
        check(
          (await instructions()).content === content && (await read()) === s.nextSoul,
          'postflight',
        )
        return { verified: true, historyPreserved: true, instructionsPreserved: true }
      }
      let reserved = false
      async function dispatch({ actor, readOnly, base: b, method, scope: s }) {
        assert.deepEqual(b, {
          companyId,
          tenant: 'Design',
          origin: cfg.baseUrl,
          connectionId: sha(JSON.stringify([cfg.token.secretId, cfg.token.version])),
        })
        check(
          actor === user.id || (readOnly && ['authorize', 'probe'].includes(method)),
          'identity',
        )
        await admin()
        check(
          s.companyId === companyId && s.tenant === 'Design' && (s.source ?? s.target) === id,
          'context',
        )
        if (s.op === 'create' && s.profile === 'novo' && !reserved && !readOnly) {
          if (method === 'reserve') {
            reserved = true
            return true
          }
          if (method === 'authorize') return true
        }
        check(!s.profile || s.profile === 'demo', 'profile')
        switch (method) {
          case 'authorize':
            if (s.op === 'sync')
              return (
                (
                  await rows(
                    `select ticket from lab_reviews where ticket=$1 and scope->>'digest'=$2 and approver=$3 and status='applied'`,
                    [s.transition?.ticket, s.transition?.digest, user.id],
                  )
                ).length === 1
              )
            return ['inspect', 'existing', 'new', 'preview', 'confirm'].includes(s.op)
          case 'profiles':
            return ['demo']
          case 'instructions':
            return instructions()
          case 'plan':
            return { kind: 'switch', target: id, gateway, revision: await revision() }
          case 'probe':
            return {
              ...s,
              agentId: id,
              ready: true,
              assignable: true,
              revision: sha(await proof(s.phase)),
            }
          case 'review':
            await rows(
              `insert into lab_reviews(ticket,requester,scope,status,expires) values($1,$2,$3,'review',$4)`,
              [s.ticket, actor, binding(s), s.expires],
            )
            return true
          case 'authorizeTransition':
            return authorized(s)
          case 'transition':
            return transition(s)
          case 'reconciled':
            return (
              (
                await rows(
                  `select ticket from lab_reviews where ticket=$1 and status='rolled_back'`,
                  [s.attempt],
                )
              ).length === 1 &&
              (await read()) === initial &&
              (await snapshot()).adapter_type === 'process'
            )
          default:
            throw Error('method')
        }
      }
      let busy = false
      server.on('request', async (req, res) => {
        if (busy) {
          res.writeHead(409).end()
          return
        }
        busy = true
        try {
          let body = ''
          for await (const part of req) body += part
          res.end(JSON.stringify(await dispatch(JSON.parse(body))))
        } catch (e) {
          console.log('Lab refusal:', e.code ?? e.message.slice(0, 45))
          res.writeHead(403).end()
        } finally {
          busy = false
        }
      })
      server.listen(join(dir, 'lab.sock'))
      await once(server, 'listening')
      await chmod(join(dir, 'lab.sock'), 0o600)
      const step = (op, extra = {}) => action('leadership', { op, profile: 'demo', ...extra })
      const preview = async () => {
        await step('existing')
        const p = await step('preview')
        check(p.preview === content && p.kind === 'switch', p.error ?? 'preview')
        const [{ scope }] = await rows('select scope from lab_reviews where ticket=$1', [p.ticket])
        check(
          scope.profile === 'demo' &&
            scope.companyId === companyId &&
            scope.source === id &&
            scope.gateway === gateway,
          'review',
        )
        return { ticket: p.ticket, scope }
      }
      const confirm = (p) => step('confirm', { ticket: p.ticket, confirm: true })
      await step('new')
      const created = await step('create', { profile: 'novo', confirm: true })
      assert.equal(await realpath(join(profile, '../novo')), join(dir, '.hermes/profiles/novo'))
      check(created.created === 'novo', created.error ?? 'creation')
      assert.ok((await step('create', { profile: 'novo', confirm: true })).error)
      assert.equal((await step('cancel')).cancelled, true)
      assert.equal((await snapshot()).adapter_type, 'process')
      console.log('PASS isolated profile creation, cancellation, no leadership change')
      const options = await step('existing')
      check(options.profiles?.[0] === 'demo', options.error ?? 'options')
      const denied = await preview()
      await assert.rejects(approve(denied.ticket, { ...denied.scope, profile: 'other' }))
      assert.ok((await confirm(denied)).error)
      const revoked = await preview()
      await approve(revoked.ticket, revoked.scope)
      await rows(`update lab_reviews set status='revoked' where ticket=$1`, [revoked.ticket])
      assert.ok((await confirm(revoked)).error)
      const stale = await preview()
      await approve(stale.ticket, stale.scope)
      await writeFile(soul, 'Edição concorrente')
      assert.ok((await confirm(stale)).error)
      assert.equal(await read(), 'Edição concorrente')
      await writeFile(soul, initial)
      console.log('PASS wrong scope, missing approval and concurrent policy edit refused')
      const retry = await preview()
      await approve(retry.ticket, retry.scope)
      fault = true
      assert.ok((await confirm(retry)).error)
      fault = false
      assert.equal(await read(), initial)
      assert.equal((await snapshot()).adapter_type, 'process')
      assert.equal(
        (await rows('select status from lab_reviews where ticket=$1', [retry.ticket]))[0].status,
        'rolled_back',
      )
      console.log('PASS injected failure after both writes: transaction and profile rolled back')
      const p = await preview()
      await approve(p.ticket, p.scope)
      const result = await confirm(p)
      check(result.verified, result.error ?? 'confirmation')
      assert.ok((await confirm(p)).error)
      const after = await snapshot()
      assert.equal(after.adapter_type, 'hermes_gateway')
      assert.equal(after.revision_id, before.revision_id)
      assert.equal((await read()).split('clipspan:begin:').length, 2)
      assert.ok((await read()).startsWith(initial))
      assert.equal((await rows(`select ticket from lab_reviews where status='applied'`)).length, 1)
      console.log(
        'PASS authenticated approval, same CEO, revision history, live gateway, no replay or sync',
      )
    },
  }
}
