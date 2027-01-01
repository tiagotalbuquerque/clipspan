// After build: npm install --prefix .qa-local --ignore-scripts react@19 react-dom@19 jsdom@26
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { createTestHarness } from '@paperclipai/plugin-sdk/testing'
import manifest from '../src/manifest.js'
import { makePlugin } from '../src/worker.js'

const require = createRequire(new URL('../.qa-local/package.json', import.meta.url))
const { JSDOM } = require('jsdom')
const React = require('react')
const { act } = React

test('built setup page with React and SDK: blocked, linked, preview, stop', async (t) => {
  const dom = new JSDOM('<div id="app"></div>', { url: 'https://test.invalid/' })
  globalThis.window = dom.window
  globalThis.document = window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const { createRoot } = require('react-dom/client')
  const result = await build({
    entryPoints: ['dist/ui/index.js'],
    format: 'cjs',
    bundle: true,
    write: false,
    external: ['react'],
  })
  const mod = { exports: {} }
  new Function('module', 'require', result.outputFiles[0].text)(mod, require)
  const root = createRoot(document.querySelector('#app'))
  t.after(async () => {
    await act(() => root.unmount())
    dom.window.close()
  })
  const [a, b] = [crypto.randomUUID(), crypto.randomUUID()]
  const companies = [
    { id: a, name: 'Alfa' },
    { id: b, name: 'Beta' },
  ]
  const cfg = {
    enabled: false,
    baseUrl: 'https://panel.invalid',
    authorizedGroups: ['Design'],
    token: { type: 'secret_ref', secretId: crypto.randomUUID() },
  }
  const h = createTestHarness({ manifest, config: cfg })
  const blocked = createTestHarness({ manifest, config: {} })
  let prepared = false
  let offer,
    offline = false,
    denied = false,
    expired = false,
    visible = companies,
    slow,
    delayed,
    lost = false
  blocked.ctx.config.get = async () => (prepared ? cfg : {})
  blocked.ctx.secrets.resolve = async () => 'fixture'
  await makePlugin().definition.setup(blocked.ctx)
  await makePlugin({
    leadership: {
      open: async () => ({
        requireAdminSave: true,
        authorize: async () => true,
        probe: async ({ companyId, tenant, profile, gateway, target }) => ({
          companyId,
          tenant,
          profile,
          gateway,
          agentId: target,
          revision: 'local-test',
          ready: true,
          assignable: true,
        }),
      }),
    },
  }).definition.setup(h.ctx)
  h.ctx.config.get = async () => structuredClone(cfg)
  h.ctx.secrets.resolve = async () => 'fixture'
  const agent = {
    id: crypto.randomUUID(),
    companyId: b,
    role: 'ceo',
    status: 'idle',
    adapterType: 'hermes_gateway',
    adapterConfig: { apiBaseUrl: 'https://gateway.invalid/p/reservado' },
  }
  h.ctx.agents.list = async ({ offset }) => (offset ? [] : [agent])
  const actions = [],
    writes = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const path = String(url)
    const body = opts.body && JSON.parse(opts.body)
    if (path.startsWith('https://panel.invalid/'))
      return Response.json(
        path.includes('/boards?')
          ? { boards: [{ slug: 'paperclip' }] }
          : { tenants: ['Design', 'Private'] },
      )
    if (path === '/api/companies?scope=accessible') {
      await slow
      return expired ? new Response(null, { status: 401 }) : Response.json(visible)
    }
    if (path === '/api/plugins/ui-contributions')
      return Response.json([{ pluginKey: 'clipspan', pluginId: 'fixture' }])
    if (path.startsWith('/api/plugins/fixture/config?') && path.endsWith(a) && delayed)
      return delayed
    if (path.startsWith('/api/plugins/fixture/config?'))
      return Response.json({ configJson: path.endsWith(b) || prepared ? cfg : {} })
    if (path === '/api/plugins/fixture/config') {
      assert.equal(body.companyId, prepared ? a : b)
      if (denied) return new Response(null, { status: 403 })
      writes.push(body.configJson)
      for (const key of Object.keys(cfg)) delete cfg[key]
      Object.assign(cfg, body.configJson)
      if (lost) throw Error('connection lost')
      return Response.json({})
    }
    assert.equal(path, '/api/plugins/fixture/bridge/action')
    const { companyId, key, params } = body
    actions.push(params.op ?? key)
    if (offline && key === 'discover-tenants') return new Response(null, { status: 503 })
    if (companyId === a && offer)
      return Response.json({
        data:
          key === 'setup-status'
            ? { offer, groups: Array.isArray(cfg.authorizedGroups), leadership: false }
            : { tenants: [offer.tenant] },
      })
    const sdk = companyId === a ? blocked : h
    return Response.json({
      data: await sdk.performAction(
        key,
        { ...params, companyId },
        { companyId, actor: { type: 'user', userId: 'demo', companyId } },
      ),
    })
  })
  const all = (sel) => [...document.querySelectorAll(sel)]
  const select = (el, v) =>
    act(async () => {
      el.value = v
      el.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
  const click = (el) =>
    act(async () => {
      assert.ok(el && !el.disabled, document.body.textContent)
      el.click()
    })
  const button = (str) => all('button').find((el) => el.textContent.includes(str))
  async function chooseDesign() {
    // While discovery is pending the only select may be the organization.
    const group = () => document.querySelector('option[value="Design"]')?.closest('select')
    for (let i = 0; !group() && i < 100; i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 10)))
    }
    assert.ok(group(), document.body.textContent)
    await select(group(), 'Design')
  }
  await act(async () => root.render(React.createElement(mod.exports.ClipspanPage)))
  assert.deepEqual(actions, [])
  await select(all('select')[0], a)
  // setup-status checks the local socket asynchronously, outside React's microtasks.
  for (let i=0; i<100 && document.body.textContent.includes('Verificando o que'); i++) {
    await act(async () => new Promise(resolve => setTimeout(resolve, 10)))
  }
  assert.match(document.body.textContent, /Configuração pausada/)
  assert.deepEqual(actions, ['setup-status'])
  await select(all('select')[0], b)
  assert.doesNotMatch(document.body.textContent, /Private|reservado/)
  assert.equal(all('[type=radio]').length, 0)
  await chooseDesign()
  await click(button('Salvar grupo'))
  assert.equal(writes[0].enabled, false)
  await click(button('Identificar'))
  assert.doesNotMatch(document.body.textContent, /reservado/)
  await click(button('Usar perfil existente'))
  assert.match(document.body.textContent, /reservado/)
  await click(button('Revisar'))
  assert.equal(button('Confirmar vínculo').disabled, true)
  await click(all('[type=checkbox]')[0])
  await click(button('Confirmar vínculo'))
  await click(all('[type=radio]')[1])
  await click(button('Salvar em modo de teste'))
  assert.match(writes[1].linkApproval, /^[a-f0-9]{64}$/)
  assert.equal(writes[2].linkApproval, writes[1].linkApproval)
  assert.equal(writes[2].dryRun, true)
  await click(all('[type=checkbox]').at(-1))
  assert.equal(button('Ativar sincronização').disabled, true)
  await click(all('[type=checkbox]').at(-1))
  await click(button('Ativar sincronização'))
  assert.equal(writes[3].dryRun, false)
  assert.equal(writes[3].linkApproval, writes[1].linkApproval)
  await click(all('[type=radio]')[0])
  await click(button('Salvar com cartões desligados'))
  assert.deepEqual(
    writes.map((c) => c.enabled),
    [false, false, true, true, false],
  )
  assert.equal(writes[4].linkApproval, undefined)
  assert.deepEqual(actions, [
    'setup-status',
    'setup-status',
    'discover-tenants',
    'discover-tenants',
    'inspect',
    'existing',
    'preview',
    'confirm',
    'discover-tenants', // preview
    'discover-tenants', // activation
  ])
  prepared = true
  delete cfg.companies
  await select(all('select')[0], a)
  assert.doesNotMatch(document.body.textContent, /Private|novo grupo/)
  await chooseDesign()
  await click(button('Salvar grupo'))
  assert.deepEqual(cfg.companies, [{ companyId: a, tenant: 'Design', mode: 'off' }])
  assert.equal(cfg.enabled, false)
  assert.equal(cfg.dryRun, true)
  assert.equal(button('Identificar'), undefined)
  assert.equal(all('[type=radio]').length, 0)
  assert.match(document.body.textContent, /Aguardando.*liderança/)
  cfg.authorizedGroups = []
  await click(button('Atualizar grupos'))
  assert.doesNotMatch(document.body.textContent, /Design/)
  for (const key of Object.keys(cfg)) delete cfg[key]
  offer = { origin: 'http://127.0.0.1:9876', grant: crypto.randomUUID(), tenant: 'Oficina' }
  await select(all('select')[0], b)
  await select(all('select')[0], a)
  assert.deepEqual(cfg, {})
  assert.match(document.body.textContent, /Oficina/)
  assert.equal(all('input').length, 0)
  denied = true
  await click(button('Conectar e salvar'))
  assert.match(document.body.textContent, /Somente um administrador/)
  assert.deepEqual(cfg, {})
  denied = false
  await click(button('Conectar e salvar'))
  assert.equal(cfg.localGrant, offer.grant)
  assert.equal(cfg.token, undefined)
  assert.equal(cfg.enabled, false)
  assert.match(document.body.textContent, /Aguardando.*liderança/)
  expired = true
  await act(async () =>
    root.render(React.createElement(mod.exports.ClipspanPage, { key: 'expired' })),
  )
  assert.match(document.body.textContent, /Entre novamente no Paperclip/)
  assert.equal(all('select').length, 0)
  expired = false
  const reopen = (key) =>
    act(async () => root.render(React.createElement(mod.exports.ClipspanPage, { key })))
  const total = writes.length
  let resume
  slow = new Promise((resolve) => {
    resume = resolve
  })
  visible = []
  await reopen('loading')
  assert.match(document.body.textContent, /Carregando organizações/)
  await act(async () => resume())
  assert.match(document.body.textContent, /Nenhuma organização/)
  visible = [companies[0]]
  await reopen('only')
  assert.equal(all('select')[0].value, a)
  assert.equal(button('Conectar e salvar'), undefined)
  assert.equal(writes.length, total)
  visible = companies
  delayed = new Promise((resolve) => {
    resume = resolve
  })
  await reopen('race')
  await select(all('select')[0], a)
  await select(all('select')[0], b)
  await act(async () => resume(Response.json({ configJson: { baseUrl: 'https://stale.invalid' } })))
  assert.equal(all('select')[0].value, b)
  assert.doesNotMatch(document.body.textContent, /stale.invalid/)
  assert.equal(writes.length, total)
  delayed = null
  for (const key of Object.keys(cfg)) delete cfg[key]
  await select(all('select')[0], a)
  cfg.dryRun = true
  await click(button('Conectar e salvar'))
  assert.match(document.body.textContent, /configuração mudou/)
  assert.equal(writes.length, total)
  visible = [companies[0]]
  await reopen('lost')
  lost = true
  await click(button('Conectar e salvar'))
  assert.match(document.body.textContent, /Recarregue antes/)
  assert.equal(writes.length, total + 1)
  await reopen('recovered')
  assert.match(document.body.textContent, /Aguardando.*liderança/)
  assert.equal(writes.length, total + 1)
  cfg.enabled = true
  cfg.companies[0].mode = 'observe'
  cfg.linkApproval = 'a'.repeat(64)
  cfg.companies.push({ companyId: b, tenant: 'Outro', mode: 'off' })
  const before = structuredClone(cfg)
  offline = true
  await reopen('offline')
  assert.deepEqual(cfg, before)
  assert.doesNotMatch(document.body.textContent, /grupo salvo não está autorizado|Outro/)
  await click(all('[type=radio]')[0])
  await click(button('Salvar com cartões desligados'))
  delete before.linkApproval
  assert.deepEqual(cfg, { ...before, enabled: false })
  offline = false
  offer = { ...offer, grant: crypto.randomUUID() }
  await reopen('renew')
  await click(button('Conectar e salvar'))
  assert.equal(cfg.localGrant, offer.grant)
  assert.equal(cfg.enabled, false)
  assert.deepEqual(cfg.companies.find(c => c.companyId === b), before.companies[1])
  offer = null
  prepared = false
  visible = [companies[1]]
  Object.assign(cfg, {
    baseUrl: 'https://panel.invalid',
    token: { type: 'secret_ref', secretId: crypto.randomUUID() },
    authorizedGroups: ['Design'],
    companies: [{ companyId: b, tenant: 'Design', mode: 'off' }],
  })
  delete cfg.localGrant
  denied = true
  await reopen('denied-review')
  await click(button('Identificar'))
  await click(button('Usar perfil existente'))
  await click(button('Revisar'))
  await click(all('[type=checkbox]')[0])
  await click(button('Confirmar vínculo'))
  assert.match(document.body.textContent, /Somente um administrador/)
  assert.equal(cfg.linkApproval, undefined)
  assert.equal(actions.at(-1), 'preview')
})
