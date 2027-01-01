import { createHash, randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { leader } from './leadership.js'
import { challenge as prove, privateRequest, pairedRequest } from './local-authority.js'
import { serveRoute } from './route.js'

const consentKey = company => ({scopeKind:'company',scopeId:company,namespace:'leadership',stateKey:'consent-v1'})

// A sign-in authorizes a destination, not the dashboard's board APIs. Prove
// membership against the live consent instead of asking the legacy sync socket.
export async function confirmGroup(ctx, home, cfg, company, tenant, context) {
  const saved = await ctx.state.get(consentKey(company))
  if (!saved?.scope) return false
  const {scope,handle,profile,issuer,secret,grant} = saved
  if (!handle || !secret || !grant || scope.company !== company || scope.operator !== context?.actor?.userId ||
      saved.tenant !== tenant || cfg.localGrant !== grant || cfg.switchKey?.secretId !== secret ||
      cfg.switchKey.version !== 1 || cfg.baseUrl !== issuer || cfg.enabled !== false || cfg.dryRun !== true ||
      cfg.token || cfg.companies?.length !== 1 || cfg.companies[0].mode !== 'off' ||
      cfg.companies[0].companyId !== company || cfg.companies[0].tenant !== tenant ||
      !isDeepStrictEqual(cfg.authorizedGroups,[tenant])) throw Error()
  const live = await privateRequest(home,'signin','/status',{scope,handle})
  if (live.pending || live.profile !== profile || live.tenant !== tenant || live.origin !== issuer ||
      live.gateway !== cfg.switchGateway) throw Error()
  await prove(home,{companyId:company,target:scope.target,tenant,origin:issuer,profile,gateway:live.gateway})
  return true
}

export function consentAction(ctx, home, requireOperator) {
  const pending = new Map(), busy = new Set()
  let relay
  function listen() {
    return relay ??= serveRoute(home).catch(error => { relay = null; throw error })
  }
  listen().catch(() => {}) // Absent on legacy installs. Retry on explicit pairing.
  return async (params, context) => {
    requireOperator(params, context)
    const company = context.companyId, operator = context.actor.userId
    if (busy.has(company)) throw Error('Operação em andamento.')
    busy.add(company)
    try {
      if (params.operator !== operator) throw Error()
      const key = consentKey(company)
      const record = await ctx.state.get(key)
      const saved = record?.scope ? record : null
      const {origin, target, digest, op, state} = params
      if (op === 'session') {
        if (!saved || saved.scope.operator !== operator || saved.scope.company !== company ||
            saved.scope.origin !== origin) return {authenticated:false}
        if (saved.revoked) return {cleanup:true}
        const current = await leader(ctx,company)
        if (current.source !== saved.scope.target) throw Error()
        const choice = await privateRequest(home,'signin','/resolve',{scope:saved.scope,handle:saved.handle})
        if (choice.profile !== saved.profile || choice.tenant !== saved.tenant) throw Error()
        return {authenticated:true,profile:saved.profile,tenant:saved.tenant,linked:current.linked===saved.profile}
      }
      if (op === 'revoke' || op === 'clean') {
        if (!saved || saved.scope.operator !== operator || saved.scope.origin !== origin ||
            saved.scope.company !== company) throw Error()
        if (op === 'clean') {
          if (!saved.revoked || !isDeepStrictEqual((await ctx.config.get(company)) ?? {}, saved.previous)) throw Error()
          await ctx.state.set(key,{})
          return {clean:true}
        }
        // A second tab or a reload can miss the UI's migration flag. Do not
        // tear down the active CEO's route before the conditional undo.
        if (saved.handle) {
          if (saved.secret && (await leader(ctx,company)).gateway === 'http://127.0.0.1:18642/p/'+saved.profile) throw Error()
          await privateRequest(home,'signin','/revoke',{scope:saved.scope,handle:saved.handle})
        }
        else if (!saved.revoked) throw Error()
        for (const [state, entry] of pending) if (entry.scope.company === company) pending.delete(state)
        const {handle, ...binding} = saved
        await ctx.state.set(key, {...binding,revoked:true})
        return {revoked:true,reservation:saved.reservation,previous:saved.previous,secret:saved.secret}
      }
      if (!/^[0-9a-f]{64}$/.test(digest)) throw Error()
      const scope = {company, operator, origin, target, digest}
      const call = (operation, extra) => privateRequest(home, 'signin', '/'+operation, {scope,...extra})
      // A revoked binding can request fresh consent for a new AGENTS.md revision.
      // Never carry a live grant or pending verifier across revisions.
      if (saved && !isDeepStrictEqual(saved.handle ? saved.scope : {...saved.scope,digest}, scope)) throw Error()
      const cfg = (await ctx.config.get(company)) ?? {}
      const current = await leader(ctx,company)
      if (current.source !== target || cfg?.enabled) throw Error()
      if (saved?.revoked) throw Error()
      if (op === 'resume' && saved?.handle) {
        const choice = await call('resolve',{handle:saved.handle})
        if (choice.profile!==saved.profile || choice.tenant!==saved.tenant) throw Error()
        return {...choice,origin:saved.issuer,renewed:!!saved.secret,reservation:saved.reservation,previous:saved.previous}
      }
      if (saved?.handle && (op === 'prepare' || op === 'status')) {
        const {handle, profile, tenant, issuer} = saved
        const gateway = 'http://127.0.0.1:18642/p/'+profile
        if (!cfg?.localGrant || cfg.switchGateway !== gateway || cfg.baseUrl !== issuer ||
            cfg.enabled !== false || cfg.dryRun !== true || cfg.token || cfg.linkApproval ||
            cfg.companies?.length !== 1 || cfg.companies[0].companyId !== company ||
            cfg.companies[0].mode !== 'off' || cfg.companies[0].tenant !== tenant ||
            !isDeepStrictEqual(cfg.authorizedGroups,[tenant]) || cfg.switchKey?.type !== 'secret_ref' ||
            cfg.switchKey.version !== 1 || (saved.secret && saved.secret !== cfg.switchKey.secretId)) throw Error()
        await listen()
        if (op === 'prepare') {
          const credential = await ctx.secrets.resolve(cfg.switchKey,{companyId:company,configPath:'switchKey'})
          if (!/^[a-f0-9]{64}$/.test(credential)) throw Error()
          if ((saved.grant || saved.reservation) !== cfg.localGrant) throw Error()
          if (!saved.secret) await ctx.state.set(key,{...saved,secret:cfg.switchKey.secretId,grant:cfg.localGrant})
          return await call(op,{handle,credential})
        }
        const status = await call(op,{handle})
        if (status.pending) return {pending:true}
        if (status.gateway !== gateway || status.profile !== profile || status.origin !== issuer || status.tenant !== tenant) throw Error()
        const destination = {companyId:company,tenant,target,profile,origin:issuer,gateway}
        const {ready,login} = await pairedRequest(home,destination,'/provider',destination)
        // Prove the actual adapter path as well as the independent host identity.
        if (!/^[a-z][a-z0-9_-]{0,62}$/.test(profile) || saved.secret !== cfg.switchKey.secretId) throw Error()
        const token = await ctx.secrets.resolve(cfg.switchKey,{companyId:company,configPath:'switchKey'})
        if (!/^[a-f0-9]{64}$/.test(token)) throw Error()
        const response = await fetch(gateway+'/v1/models',{redirect:'error',signal:AbortSignal.timeout(4000),
          headers:{Authorization:'Bearer '+token}})
        if (!response.ok || !Array.isArray((await response.json()).data)) throw Error()
        return {paired:true,profile,tenant,providerReady:ready === true,linked:current.gateway===gateway,
          ...(!ready && login && issuer.startsWith('https://') ? {providerUrl:issuer+'/api/plugins/clipspan/provider/'+profile} : {})}
      }
      if (op === 'begin') {
        for (const [k,v] of pending) if (v.expiry <= Date.now()) pending.delete(k)
        if (pending.size >= 128) throw Error()
        const verifier = randomBytes(32).toString('hex')
        const challenge = createHash('sha256').update(verifier).digest('hex')
        const result = await call(op, {challenge,returnPath:params.returnPath})
        pending.set(result.state, {scope, verifier, cfg, issuer:new URL(result.url).origin, expiry:Date.now()+300000})
        return {state:result.state, url:result.url}
      }
      const entry = pending.get(state)
      if (!entry || !isDeepStrictEqual(entry.scope,scope) || entry.expiry <= Date.now()) throw Error()
      pending.delete(state)
      if (op === 'denied') return {cancelled:true} // Already consumed by Hermes.
      if (op === 'cancel') return await call(op,{state})
      if (op !== 'exchange' || !isDeepStrictEqual(entry.cfg,cfg)) throw Error()
      const {handle} = await call(op,{state, verifier:entry.verifier, code:params.code, previous:saved?.handle})
      try {
        const choice = await call('resolve',{handle})
        const previous = saved?.previous ?? cfg
        if (previous.authorizedGroups && !previous.authorizedGroups.includes(choice.tenant) ||
            previous.companies?.some(c=>c.companyId!==company || c.tenant!==choice.tenant || c.mode!=='off')) throw Error()
        const reservation = saved?.reservation ?? saved?.grant ?? crypto.randomUUID()
        await ctx.state.set(key, {scope,handle,issuer:entry.issuer,profile:choice.profile,tenant:choice.tenant,previous,reservation,
          ...(saved?.secret ? {secret:saved.secret,grant:saved.grant} : {})})
        return {profile:choice.profile, tenant:choice.tenant, create:choice.create,renewed:!!saved?.secret,previous,reservation}
      } catch (error) {
        await call('revoke',{handle})
        throw error
      }
    } catch {
      throw Error('Não foi possível confirmar a autorização do Hermes para esta empresa.')
    } finally { busy.delete(company) }
  }
}
