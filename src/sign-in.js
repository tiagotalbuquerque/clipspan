import { dashboardAddress } from './dashboard.js'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
export function pairingConfig(previous,companyId,choice,secretId) {
  const {profile,tenant,origin} = choice
  if (!uuid.test(companyId) || !uuid.test(secretId) ||
      (!choice.authorized && tenant !== 'org-'+companyId) ||
      !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(tenant) || tenant === 'default' ||
      !/^[a-z][a-z0-9_-]{0,62}$/.test(profile) || ['default','hermes'].includes(profile) ||
      !origin || dashboardAddress(origin).origin !== origin || previous.enabled || previous.switchKey ||
      previous.switchGateway || previous.localGrant || previous.linkApproval ||
      (previous.token && (!previous.baseUrl || previous.token.type !== 'secret_ref' || !uuid.test(previous.token.secretId))) ||
      previous.companies?.some(c=>c.companyId!==companyId || c.tenant!==tenant || c.mode!=='off') ||
      (previous.authorizedGroups && !previous.authorizedGroups.includes(tenant))) throw Error()
  return {baseUrl:origin, enabled:false, dryRun:true, localGrant:choice.reservation ?? crypto.randomUUID(),
    companies:[{companyId,tenant,mode:'off'}],authorizedGroups:[tenant],
    switchKey:{type:'secret_ref',secretId,version:1},switchGateway:'http://127.0.0.1:18642/p/'+profile}
}

function equivalent(a,b) {
  return a === b || (!!a && !!b && typeof a==='object' && typeof b==='object' &&
    Array.isArray(a)===Array.isArray(b) && Object.keys(a).length===Object.keys(b).length &&
    Object.keys(a).every(k=>Object.hasOwn(b,k) && equivalent(a[k],b[k])))
}

async function reserve(api,plugin,companyId,choice) {
  const endpoint = `plugins/${encodeURIComponent(plugin)}/config`
  const config = async () => (await api(endpoint+'?companyId='+companyId))?.configJson ?? {}
  const before = await config()
  const name = 'clipspan_'+choice.reservation.replaceAll('-','')
  if (before.localGrant === choice.reservation) return
  if (!equivalent(before,choice.previous)) throw Error()
  const next = pairingConfig(before, companyId, {...choice,authorized:true}, crypto.randomUUID())
  const companies = await api('companies?scope=accessible')
  if (!companies.some(c => c.id === companyId)) throw Error()
  for (const company of companies) {
    if (!uuid.test(company.id)) throw Error()
    for (const a of await api(`companies/${company.id}/agents`)) {
      if (a.companyId !== company.id || (a.adapterType === 'hermes_gateway' &&
          decodeURIComponent(new URL(a.adapterConfig.apiBaseUrl).pathname).replace(/\/+$/, '') === '/p/'+choice.profile)) throw Error()
    }
  }
  const vault = `companies/${companyId}/secrets`
  const {id} = (await api(vault)).find(s=>s.name===name) ?? await api(vault,{
    name,
    value:Array.from(crypto.getRandomValues(new Uint8Array(32)), n=>n.toString(16).padStart(2,'0')).join(''),
  })
  if (!uuid.test(id) || JSON.stringify(await config()) !== JSON.stringify(before)) throw Error()
  next.switchKey.secretId = id
  await api(endpoint,{companyId,configJson:next})
  const live = await config()
  if (live.switchKey?.secretId !== id || live.switchKey.version !== 1 || live.enabled !== false ||
      live.switchGateway !== next.switchGateway || live.localGrant !== next.localGrant) throw Error()
}

export function acceptsReturn(event, popup, issuer, state) {
  const d = event.data
  return !!popup && event.source === popup && event.origin === issuer &&
    d?.type === 'clipspan' && d.state === state &&
    (d.code === null || (typeof d.code === 'string' && /^[\w-]{32}$/.test(d.code)))
}

const tabKey = 'clipspan:pending:v1'
export function takeReturn() {
  if (typeof location === 'undefined' || !location.hash?.startsWith('#clipspan=')) return
  const match = /^#clipspan=([\w-]{43})\.([\w-]{32}|denied)$/.exec(location.hash)
  window.history.replaceState(window.history.state,'',location.pathname+location.search)
  if (!match) return
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(tabKey))
    if (!saved || saved.state !== match[1] || saved.origin !== location.origin ||
        saved.path !== location.pathname || location.search || saved.expires <= Date.now()) return
    window.sessionStorage.removeItem(tabKey)
    return {...saved, code:match[2] === 'denied' ? null : match[2]}
  } catch { return }
}

export async function startSignIn(api, plugin, companyId, signal, mode) {
  let popup = null
  if (mode === 'begin') {
    try { popup = window.open('about:blank', '_blank', 'popup,width=640,height=800') } catch {}
  }
  let cancel
  try {
    const user = (await api('auth/get-session')).user.id
    if (!user || !(await api('cli-auth/me')).isInstanceAdmin) throw Error()
    if (mode === 'revoke') {
      const endpoint = `plugins/${encodeURIComponent(plugin)}`
      const act = async op => (await api(endpoint+'/bridge/action', {
        key:'hermes-signin', companyId, params:{companyId, op, operator:user, origin:location.origin},
      })).data
      const data = await act('revoke')
      if (!data?.revoked) throw Error()
      if (data.reservation) {
        const config = async () => (await api(endpoint+'/config?companyId='+companyId))?.configJson ?? {}
        const current = await config()
        const vault = `companies/${companyId}/secrets`
        const name = 'clipspan_'+data.reservation.replaceAll('-','')
        const own = (await api(vault)).find(s=>s.name===name)
        if (own && data.secret && own.id !== data.secret) throw Error()
        if (own && (await api(`companies/${companyId}/agents`)).some(a=>JSON.stringify(a).includes(own.id))) throw Error()
        if (current.localGrant === data.reservation) {
          if (!own || current.switchKey?.secretId !== own.id || current.enabled) throw Error()
          await api(endpoint+'/config',{companyId,configJson:data.previous})
        }
        if (!equivalent(await config(),data.previous)) throw Error()
        if (own && (!uuid.test(own.id) || !(await api('secrets/'+own.id,undefined,'DELETE')).ok)) throw Error()
        if (!(await act('clean')).clean) throw Error()
      }
      return data
    }
    const leaders = (await api(`companies/${companyId}/agents`)).filter(a =>
      a.companyId === companyId && a.role === 'ceo' && !['terminated','rejected'].includes(a.status))
    if (leaders.length !== 1 || !/^[a-f0-9-]{36}$/.test(leaders[0].id)) throw Error()
    const target = leaders[0].id
    const file = await api(`agents/${target}/instructions-bundle/file?path=AGENTS.md`)
    if (!file.isEntryFile || typeof file.content !== 'string') throw Error()
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(file.content))),
      n => n.toString(16).padStart(2,'0')).join('')
    async function call(op, extra = {}) {
      const {data} = await api(`plugins/${encodeURIComponent(plugin)}/bridge/action`, {
        key:'hermes-signin', companyId, params:{companyId, op, target, digest, operator:user, origin:location.origin, ...extra},
      })
      if (!data || data.error) throw Error()
      return data
    }
    async function connect() {
      await call('prepare')
      for (let n=0;n<120;n++) {
        signal.throwIfAborted()
        const status = await call('status')
        if (status.paired) return status
        await new Promise(resolve => setTimeout(resolve, 2000))
      }
      throw Error()
    }
    if (mode === 'resume') {
      const choice = await call('resume')
      if (!choice.renewed) await reserve(api,plugin,companyId,choice)
      return await connect()
    }
    async function exchange(state, code, issuer) {
      if ((await api('auth/get-session')).user.id !== user) throw Error()
      signal.throwIfAborted()
      cancel = null
      const result = await call('exchange', {code,state})
      if (!result.renewed) await reserve(api, plugin, companyId, {...result,origin:issuer})
      return await connect()
    }
    if (typeof mode === 'object') {
      if (mode.user !== user || mode.companyId !== companyId || mode.plugin !== plugin ||
          mode.target !== target || mode.digest !== digest || mode.origin !== location.origin ||
          mode.expires <= Date.now()) throw Error()
      if (!mode.code) {
        await call('denied',{state:mode.state})
        return {denied:true}
      }
      return await exchange(mode.state,mode.code,mode.issuer)
    }
    const {url, state} = await call('begin',popup ? {} : {returnPath:location.pathname})
    const dest = new URL(url)
    const issuer = dashboardAddress(dest.origin).origin
    if (!issuer || issuer !== dest.origin || dest.username || dest.password || dest.pathname !== '/login' ||
        dest.hash || dest.searchParams.size !== 1 || !/^[\w-]{43}$/.test(state) || dest.searchParams.get('next') !== '/?clipspan=' + state) throw Error()
    cancel = () => call('cancel', {state}).catch(() => {})
    signal.throwIfAborted()
    if (!popup) {
      window.sessionStorage.setItem(tabKey,JSON.stringify({user,companyId,plugin,target,digest,issuer,state,
        origin:location.origin,path:location.pathname,expires:Date.now()+300000}))
      location.assign(url)
      cancel = null
      return {redirecting:true}
    }
    const code = await new Promise((resolve, reject) => {
      function finish(value) {
        window.removeEventListener('message', receive)
        signal.removeEventListener('abort', abort)
        clearInterval(poll)
        clearTimeout(timer)
        if (value) resolve(value)
        else reject(Error('Conexão cancelada ou expirada.'))
      }
      function receive(event) {
        if (!acceptsReturn(event, popup, issuer, state)) return
        if (event.data.code === null) cancel = () => call('denied', {state}).catch(() => {})
        finish(event.data.code)
      }
      const abort = () => finish(null)
      const timer = setTimeout(abort, 300000)
      const poll = setInterval(() => { if (popup.closed) abort() }, 1000)
      signal.addEventListener('abort', abort)
      window.addEventListener('message', receive)
      try { popup.location.replace(url) } catch { abort() }
    })
    return await exchange(state,code,issuer)
  } finally {
    popup?.close()
    if (cancel) await cancel()
  }
}
