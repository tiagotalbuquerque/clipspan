import { createHash, randomBytes } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { leader } from './leadership.js'
import { challenge as prove, privateRequest } from './local-authority.js'
import { serveRoute } from './route.js'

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
      const key = {scopeKind:'company', scopeId:company, namespace:'leadership', stateKey:'consent-v1'}
      const saved = await ctx.state.get(key)
      const {origin, target, digest, op, state} = params
      if (op === 'revoke') {
        if (!saved?.handle || saved.scope.operator !== operator || saved.scope.origin !== origin ||
            saved.scope.company !== company) throw Error()
        await privateRequest(home,'signin','/revoke',{scope:saved.scope,handle:saved.handle})
        const {handle, ...binding} = saved
        await ctx.state.set(key, binding)
        return {revoked:true}
      }
      if (!/^[0-9a-f]{64}$/.test(digest)) throw Error()
      const scope = {company, operator, origin, target, digest}
      const call = (operation, extra) => privateRequest(home, 'signin', '/'+operation, {scope,...extra})
      if (saved && !isDeepStrictEqual(saved.scope, scope)) throw Error()
      const cfg = await ctx.config.get(company)
      if ((await leader(ctx,company)).source !== target || cfg?.enabled) throw Error()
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
          if (!saved.secret) await ctx.state.set(key,{...saved,secret:cfg.switchKey.secretId})
          return await call(op,{handle,credential})
        }
        const status = await call(op,{handle})
        if (status.pending) return {pending:true}
        if (status.gateway !== gateway || status.profile !== profile || status.origin !== issuer || status.tenant !== tenant) throw Error()
        await prove(home,{companyId:company,tenant,target,profile,origin:issuer,gateway})
        return {paired:true,profile,tenant}
      }
      if (op === 'begin') {
        for (const [k,v] of pending) if (v.expiry <= Date.now()) pending.delete(k)
        if (pending.size >= 128) throw Error()
        const verifier = randomBytes(32).toString('hex')
        const challenge = createHash('sha256').update(verifier).digest('hex')
        const result = await call(op, {challenge})
        pending.set(result.state, {scope, verifier, issuer:new URL(result.url).origin, expiry:Date.now()+300000})
        return {state:result.state, url:result.url}
      }
      const entry = pending.get(state)
      if (!entry || !isDeepStrictEqual(entry.scope,scope) || entry.expiry <= Date.now()) throw Error()
      pending.delete(state)
      if (op === 'cancel') return await call(op,{state})
      if (op !== 'exchange') throw Error()
      const {handle} = await call(op,{state, verifier:entry.verifier, code:params.code, previous:saved?.handle})
      try {
        const choice = await call('resolve',{handle})
        await ctx.state.set(key, {scope,handle,issuer:entry.issuer,profile:choice.profile,tenant:choice.tenant,
          ...(saved?.secret ? {secret:saved.secret} : {})})
        return {profile:choice.profile, tenant:choice.tenant, create:choice.create,renewed:!!saved?.secret}
      } catch (error) {
        await call('revoke',{handle})
        throw error
      }
    } catch {
      throw Error('Não foi possível confirmar a autorização do Hermes para esta empresa.')
    } finally { busy.delete(company) }
  }
}
