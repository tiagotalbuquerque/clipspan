import assert from 'node:assert/strict'
import { basename } from 'node:path'
import { chromium } from '../.qa-local/node_modules/playwright-core/index.mjs'
import { randomBytes } from 'node:crypto'
export async function browserSession(app, base) {
  assert.equal(app.host, '127.0.0.1')
  assert.equal(base, `http://127.0.0.1:${app.listenPort}/api/`)
  const browser = await chromium.launch({ args: ['--disable-dev-shm-usage'] })
  async function login(name) {
    const page = await browser.newPage()
    await page.goto(base + 'health')
    const api = async (path, body, method = body ? 'POST' : 'GET') => {
      const result = await page.evaluate(
        async ([path, body, method]) => {
          const r = await fetch('/api/' + path, {
            method,
            credentials: 'same-origin',
            redirect: 'error',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })
          if (!r.ok) return { error: r.status }
          return { data: path.startsWith('auth/') ? true : await r.json() }
        },
        [path, body, method],
      )
      if (result.error) throw Error(path.split('/').at(-1) + ' HTTP ' + result.error)
      return result.data
    }
    const account = { email: name + '@example.test', password: randomBytes(32).toString('hex') }
    await api('auth/sign-up/email', { ...account, name })
    await api('auth/sign-in/email', account)
    return { page, api }
  }
  try {
    const { page, api } = await login('operator')
    await api('bootstrap/claim', {})
    const content = 'Revisar decisões com o conselho.'
    const { createHash } = await import('node:crypto')
    const user = await page.evaluate(
      async () => (await (await fetch('/api/auth/get-session')).json()).user.id,
    )
    return {
      api,
      user,
      digest: createHash('sha256').update(content).digest('hex'),
      close: () => browser.close(),
      async run({
        authorize, startPair, existingHome,
        companyId,
        agent,
        gateway,
        apiKey,
        action,
        dir,
        save,
        cfg,
        id,
        profile,
        isolated,
      }) {
        const path = 'agents/' + agent.id
        await api(
          path + '/instructions-bundle/file',
          { path: 'AGENTS.md', content, baseRevisionId: null },
          'PUT',
        )
        const config = () => api(path + '/configuration'),
          rev = () => api(path + '/config-revisions')
        await api(path, { title: 'Direção' }, 'PATCH')
        const peer = basename(existingHome)
        const report = await api(`companies/${companyId}/agents`, {
          name: peer,
          role: 'general',
          reportsTo: agent.id,
          adapterType: 'hermes_gateway',
          adapterConfig: { apiBaseUrl: gateway.replace('/p/demo', '/p/' + peer) },
        })
        const external = () => api('agents/' + report.id + '/configuration')
        const existing = await external()
        const identity = async () => {
          const a = await api(path)
          return [
            a.id,
            a.role,
            a.permissions,
            a.reportsTo,
            (await api('agents/' + report.id)).reportsTo,
          ]
        }
        const original = await identity()
        assert.equal(original.at(-1), agent.id)
        const before = await config(),
          old = await rev()
        assert(old.length)
        const other = await login('outsider')
        await assert.rejects(other.api(path, { title: 'No' }, 'PATCH'), /403|404/)
        const patch = {
          adapterType: 'hermes_gateway',
          adapterConfig: { apiBaseUrl: gateway, apiKey: { ...apiKey, version: 1 } },
          expectedConfigurationRevision: before.configurationRevision,
        }
        const foreign = await api(`companies/${isolated}/secrets`, {
          name: 'other_gateway',
          value: randomBytes(32).toString('hex'),
        })
        await assert.rejects(
          api(
            path,
            {
              ...patch,
              adapterConfig: {
                apiBaseUrl: gateway,
                apiKey: { type: 'secret_ref', secretId: foreign.id, version: 1 },
              },
            },
            'PATCH',
          ),
          /400|403|404|422/,
        )
        assert.equal((await config()).adapterType, agent.adapterType)
        console.log('PASS outsider and cross-company secret refused')
        const { readFile, writeFile } = await import('node:fs/promises')
        const soul = profile + '/SOUL.md'
        const read = () => readFile(soul, 'utf8')
        const setup = { ...cfg, switchGateway: gateway, switchKey: { ...apiKey, version: 1 } }
        const click = (name) => page.getByRole('button', { name, exact: true }).click()
        await (await import('./create-ui.mjs')).exercise({page, click, mount, save, setup, profile, peer, authorize, startPair})
        assert.equal((await config()).configurationRevision, before.configurationRevision)
        const initial = await read()
        assert.equal(initial, '# Perfil isolado\n')
        const review = async (company = companyId) =>
          page.evaluate(
            async ([id, company]) => {
              const { reviewSwitch } = await import(`/_plugins/${id}/ui/operator.js`)
              window.plan = await reviewSwitch(id, company, 'demo')
              return window.plan.preview
            },
            [id, company],
          )
        const approve = () => page.evaluate(() => window.plan.approve(true))
        await assert.rejects(review(isolated))
        assert.equal(await review(), content)
        assert(await page.evaluate(() => window.plan.cancel()))
        await assert.rejects(approve())
        assert.equal(await read(), initial)
        console.log('PASS cancellation and company isolation')
        await review()
        await writeFile(soul, 'Local edit')
        await assert.rejects(approve())
        assert.equal(await read(), 'Local edit')
        await writeFile(soul, initial)
        await review()
        await api(path, { title: 'Updated' }, 'PATCH')
        await assert.rejects(approve())
        console.log('PASS concurrent file and configuration edits')
        await review()
        await assert.rejects(page.evaluate(() => window.plan.approve(false)))
        assert.equal(await read(), initial)
        const race = await page.evaluate(async () =>
          (await Promise.allSettled([window.plan.approve(true).catch(e => {window.err = e.stack.split('\n').filter(l=>l.includes('operator.js')).map(l=>l.split('operator.js').pop()).join(','); throw e}), window.plan.approve(true)]))
            .map((r) => r.status)
            .sort(),
        )
        if (!race.includes('fulfilled')) {
          const failed = await config()
          console.error('FAIL post-switch', failed.adapterType, failed.status, Object.keys(failed.adapterConfig).join(','), (await rev()).length, await page.evaluate(() => window.err))
        }
        assert.deepEqual(race, ['fulfilled', 'rejected'])
        assert.equal((await config()).adapterType, 'hermes_gateway')
        const live = (await config()).adapterConfig
        for (const key of Object.keys(before.adapterConfig))
          if (!key.startsWith('instructions')) assert(live[key] == null)
        assert((await read()).includes(content))
        await assert.rejects(approve())
        assert.deepEqual(await identity(), original)
        console.log(
          'PASS packaged switch, unchanged role, permissions, hierarchy and replay denial',
        )
        const { readdir, stat } = await import('node:fs/promises')
        const backups = (await readdir(profile)).filter((n) => n.endsWith('.bak'))
        assert.equal(backups.length, 1)
        const backup = profile + '/' + backups[0]
        assert.equal((await stat(backup)).mode & 0o777, 0o600)
        assert.equal(await readFile(backup, 'utf8'), initial)
        await writeFile(backup, 'conflict')
        await assert.rejects(page.evaluate(() => window.plan.undo(true)))
        assert.equal((await config()).adapterType, 'hermes_gateway')
        assert((await read()).includes(content))
        await writeFile(backup, initial)
        console.log('PASS divergent backup blocks inverse PATCH')
        const board = (await import('../src/group.js')).groupClient(dir, companyId, setup, 'Design')
        await api(`companies/${companyId}/issues`, { title: 'Guard', status: 'backlog' })
        await save({
          ...setup,
          enabled: true,
          dryRun: false,
          companies: [{ companyId, tenant: 'Design', mode: 'observe' }],
        })
        const jobs = `plugins/${id}/jobs`,
          [job] = await api(jobs),
          jobPath = jobs + '/' + job.id
        const { runId } = await api(jobPath + '/trigger', {})
        let status
        for (let i = 0; i < 100; i++) {
          await new Promise((resolve) => setTimeout(resolve, 400))
          status = (await api(jobPath + '/runs')).find((r) => r.id === runId)?.status
          if (status === 'succeeded') break
        }
        assert.equal(status, 'succeeded')
        assert.equal(await board.exists(), false)
        await save(setup)
        console.log('PASS actual job blocked without separate verified link')
        assert(await page.evaluate(() => window.plan.undo(true)))
        assert.deepEqual((await config()).adapterConfig, before.adapterConfig)
        assert.equal(await read(), initial)
        console.log('PASS protected backup and conditional restore')
        assert.deepEqual(await identity(), original)
        // Mount the shipped entry point with React as the only host dependency.
        async function mount() {
        await page.goto(base + 'health')
        const { build } = await import('esbuild')
        const react = await build({
          stdin: {
            contents: `export {default} from 'react';export {createRoot} from 'react-dom/client'`,
            resolveDir: process.cwd() + '/.qa-local',
          },
          bundle: true,
          write: false,
          format: 'esm',
        })
        await page.goto(
          await page.evaluate(() =>
            URL.createObjectURL(
              new Blob(['<!doctype html><base href="' + location.origin + '/"><body></body>'], {
                type: 'text/html',
              }),
            ),
          ),
        )
        await page.evaluate(
          async ([js, id, companyId]) => {
            const map = document.createElement('script')
            map.type = 'importmap'
            map.textContent = JSON.stringify({
              imports: { react: URL.createObjectURL(new Blob([js], { type: 'text/javascript' })) },
            })
            document.head.append(map)
            const { default: React, createRoot } = await import('react')
            const { ClipspanPage } = await import(`/_plugins/${id}/ui/index.js`)
            const root = document.createElement('div')
            document.body.replaceChildren(root)
            createRoot(root).render(React.createElement(ClipspanPage, { context: { companyId } }))
          },
          [react.outputFiles[0].text, id, companyId],
        )
        page.setDefaultTimeout(10000)
        }
        assert.equal(await page.getByLabel('Perfil reservado').inputValue(), 'demo')
        await click('Revisar migração')
        await page.getByText(content, { exact: true }).waitFor()
        await page.getByText(agent.adapterType + ' →', {exact: false}).waitFor()
        await page.getByLabel(/Autorizo esta troca/).check()
        await click('Migrar CEO')
        await page.getByLabel(/Autorizo a reversão/).waitFor()
        assert.equal((await config()).adapterType, 'hermes_gateway')
        await page.getByLabel(/Autorizo a reversão/).check()
        await click('Reverter migração')
        await page.getByText(/Adaptador e SOUL.md restaurados/).waitFor()
        assert.equal(await read(), initial)
        assert.deepEqual((await config()).adapterConfig, before.adapterConfig)
        assert.equal((await config()).adapterType, agent.adapterType)
        assert.deepEqual((await external()).adapterConfig, existing.adapterConfig)
        assert.equal((await external()).configurationRevision, existing.configurationRevision)
        assert.equal(await readFile(existingHome+'/SOUL.md','utf8'), 'Perfil externo intacto')
        assert.equal(await readFile(existingHome+'/config.yaml','utf8'), '{}\n')
        await page.getByLabel('Perfil reservado').fill('')
        await page.getByLabel('Perfil reservado').fill('demo')
        await click('Revisar migração')
        await page.getByText(content, {exact:true}).waitFor()
        await click('Cancelar migração')
        await page.getByLabel('Perfil reservado').waitFor()
        assert.equal(await read(), initial)
        console.log('PASS repeat through packaged React page and fresh approval', agent.adapterType, 'external unchanged')
        const current = await config()
        const rollback = (await rev())[0].id
        const native = { ...patch, expectedConfigurationRevision: current.configurationRevision }
        await api(path, native, 'PATCH')
        await assert.rejects(api(path, native, 'PATCH'), /409/)
        await assert.rejects(
          other.api(path + '/config-revisions/' + rollback + '/rollback', {}),
          /403|404/,
        )
        await api(path + '/config-revisions/' + rollback + '/rollback', {
          expectedConfigurationRevision: current.configurationRevision,
        })
        assert.deepEqual((await config()).adapterConfig, before.adapterConfig)
        console.log(
          'PASS native rollback ignores stale expectedConfigurationRevision; PATCH rejects it',
        )
        await review()
        await page.evaluate(() => window.plan.cancel())
        await api(`companies/${companyId}/agents`, {
          name: 'Existing',
          role: 'engineer',
          reportsTo: agent.id,
          adapterType: 'hermes_gateway',
          adapterConfig: { apiBaseUrl: gateway },
        })
        await assert.rejects(review())
        assert.equal((await config()).adapterType, agent.adapterType)
        console.log('PASS duplicate external profile blocked')
      },
    }
  } catch (e) {
    await browser.close()
    throw e
  }
}
