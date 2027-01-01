import { randomUUID,createHash } from 'node:crypto'
import { isDeepStrictEqual as same } from 'node:util'
import { sync } from './sync.js'
import { paperclip } from './paperclip.js'
import { pairedRequest } from './local-authority.js'
import { confirmGroup } from './consent-action.js'

const key=(scopeId,stateKey)=>({scopeKind:'company',scopeId,namespace:'leadership',stateKey})
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
function check(ok){if(!ok) throw Error('Confira o vínculo, as permissões e a prévia dos cartões.')}

// Validate the durable rollback receipt without replacing the operator's undo plan.
export function cardLink(ctx,home,verify){
  return async companyId=>{
    const saved=await ctx.state.get(key(companyId,'consent-v1'))
    const state=await ctx.state.get(key(companyId,'verified-v1'))
    const plan=state?.rollback
    check(saved?.handle && !saved.revoked && plan?.stage==='applied' && !state.pending && state.attempt===plan.ticket)
    const {profile,tenant,scope,handle}=saved, operator=scope.operator
    const context={companyId,actor:{type:'user',companyId,userId:operator}}
    const cfg=await ctx.config.get(companyId)
    check(plan.digest===scope.digest && plan.user===operator && plan.scope.target===scope.target &&
      await confirmGroup(ctx,home,cfg,companyId,tenant,context))
    await verify({op:'switch:check',source:scope.target,user:operator,profile,revision:plan.afterRevision},context,key(companyId,'verified-v1'))
    const binding={companyId,operator,tenant,profile,ticket:plan.ticket,grant:hash(handle)}
    const h=Object.fromEntries(['list','create','update'].map(op=>[op,async(...args)=>{
      const response=await pairedRequest(home,plan.scope,'/cards',{scope:plan.scope,handle,op,args,ticket:plan.ticket})
      return response.result
    }]))
    return {binding,h}
  }
}

export function cardConsent(ctx,link){
  const previews=new Map(), busy=new Set()
  const permission=id=>key(id,'cards-v1')
  async function exclusive(id,fn){
    check(!busy.has(id));busy.add(id)
    try{return await fn()}finally{busy.delete(id)}
  }
  async function execute(id,mode,dryRun,{binding,h},activation){
    h={...h}
    check(['observe','bidirectional'].includes(mode))
    const tenant=binding.tenant,companyId=id
    const state={scopeKind:'company',scopeId:id,namespace:'signin-board',stateKey:tenant}
    const p=paperclip(ctx,{companyId,mode,dryRun})
    const snapshot=[]
    for (const [index,client] of [p,h].entries()){
      const list=client.list
      client.list=async()=>{const rows=await list();snapshot[index]=hash(rows);return rows}
      for(const op of ['create','update']){
        const write=client[op]
        client[op]=async(...args)=>{
          check(!dryRun && same(await ctx.state.get(permission(id)),{binding,mode,activation}) && same((await link(id)).binding,binding))
          return write(...args)
        }
      }
    }
    // A new approval resets inbound eligibility, never the ledger or pending writes.
    const load=async()=>{
      const prior=structuredClone(await ctx.state.get(state))
      if(prior && prior.activation!==activation) prior.mode='observe'
      return prior
    }
    const result=await sync({companyId,tenant,mode,dryRun,p,h,load,
      save:async value=>{check(!dryRun);await ctx.state.set(state,{...value,activation})}})
    return {created:result.created,updated:result.updated,unchanged:result.unchanged,conflicts:result.conflicts.length,
      errors:result.errors.length,stamp:hash(snapshot)}
  }
  return {
    exclusive,
    async off(id){previews.delete(id);await ctx.state.set(permission(id),{})},
    async action({op,mode,nonce,confirm},{companyId:id,actor}){
      return exclusive(id,async()=>{
        if(op==='off'){
          const active=await ctx.state.get(permission(id))
          check(!active?.binding || active.binding.operator===actor.userId)
          previews.delete(id);await ctx.state.set(permission(id),{});return {mode:'off'}
        }
        const dest=await link(id),{binding}=dest
        check(binding.operator===actor.userId)
        const active=await ctx.state.get(permission(id))
        if(op==='status')return {mode:same(binding,active?.binding)?active.mode:'off'}
        check(!active?.binding && ['preview','enable'].includes(op))
        const plan=previews.get(id);previews.delete(id)
        if(op==='enable')check(confirm===true && plan && plan.nonce===nonce && plan.mode===mode && same(plan.binding,binding) && plan.until>Date.now())
        const activation=op==='preview'?randomUUID():plan.activation
        const result=await execute(id,mode,true,dest,activation)
        check(!result.errors && !result.conflicts)
        if(op==='preview'){
          const nonce=randomUUID()
          previews.set(id,{nonce,mode,binding,activation,result,until:Date.now()+120000})
          const {stamp,...counts}=result
          return {...counts,nonce}
        }
        check(same(result,plan.result) && same((await link(id)).binding,binding))
        await ctx.state.set(permission(id),{binding,mode,activation})
        return {mode}
      })
    },
    async run(id){
      return exclusive(id,async()=>{
        const active=await ctx.state.get(permission(id))
        if(!active?.binding)return
        const dest=await link(id)
        check(active.activation && same(active.binding,dest.binding))
        const result=await execute(id,active.mode,false,dest,active.activation)
        check(!result.errors && !result.conflicts)
        return result
      })
    },
  }
}
