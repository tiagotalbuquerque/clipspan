import test from 'node:test'
import assert from 'node:assert/strict'
import { cardConsent } from '../src/cards.js'

test('each approval baselines inbound cards without losing pairs or ignored IDs',async()=>{
  const companyId='org', tenant='lab', actor={userId:'tester'}, state=new Map()
  const issues=[{id:'original',companyId,scope:'board',title:'Original',priority:'medium',status:'todo'}]
  const cards=[], ctx={state:{get:async k=>structuredClone(state.get(k.stateKey)),
    set:async(k,v)=>state.set(k.stateKey,structuredClone(v))},issues:{
    list:async({offset})=>issues.slice(offset),create:async x=>{
      const row={...x,id:'p'+issues.length};issues.push(row);return row
    }}}
  const h={list:async()=>structuredClone(cards),create:async x=>{
    const row={...x,id:'out',tenant};cards.push(row);return row
  },update:async(id,x)=>Object.assign(cards.find(c=>c.id===id),x)}
  let ticket='first'
  const link=async()=>({binding:{tenant,ticket,operator:actor.userId},h})
  const gate=cardConsent(ctx,link), run=()=>gate.run(companyId)
  const act=(op,opts={})=>gate.action({op,mode:'bidirectional',...opts},{companyId,actor})
  async function enable(count){
    const plan=await act('preview');assert.equal(plan.created,count)
    await act('enable',{confirm:true,nonce:plan.nonce})
  }
  const add=id=>cards.push({id,tenant,title:id,body:'Example',priority:0,status:'ready'})
  await enable(1);await run()
  for(const next of ['first','second']){
    if(next===ticket)await act('off');else await gate.off(companyId)
    ticket=next;add('paused-'+next);await run()
    assert.equal((await act('status')).mode,'off')
    const n=issues.length
    await enable(0);add('early-'+next);await run();await run()
    assert.equal(issues.length,n)
    add('new-'+next);await cardConsent(ctx,link).run(companyId);await run()
    assert.equal(issues.length,n+1);assert.equal(issues.at(-1).title,'new-'+next)
    assert.equal(cards.filter(c=>c.id==='out').length,1)
  }
  assert.equal(state.get(tenant).ignored.length,4)
  assert.equal(state.get(tenant).links.length,3)
  await gate.off(companyId)
  state.get(tenant).pending={p:null,h:'missing'}
  const held=structuredClone(state.get(tenant))
  await assert.rejects(act('preview'))
  assert.deepEqual(state.get(tenant),held)
})

test('writes require a current, matching preview and live link; off survives stale confirms',async()=>{
  const state = new Map(), companyId='org', tenant='group', actor={userId:'user'}
  const ctx={state:{get:async k=>structuredClone(state.get(k.stateKey)),set:async(k,v)=>state.set(k.stateKey,structuredClone(v))},
    issues:{list:async ({offset})=>offset?[]:[{id:'i',scope:'board',companyId,title:'Example',status:'todo',priority:'medium'}]}}
  let ticket='one';const cards=[]
  const h={list:async()=>cards,create:async x=>{const row={...x,id:'h',tenant};cards.push(row);return row}}
  const grant = cardConsent(ctx,async()=>({binding:{ticket,tenant,operator:'user'},h}))
  const action=(op,p={},user=actor)=>grant.action({op,mode:'observe',...p},{companyId,actor:user})
  await grant.run(companyId);assert.equal(cards.length,0)
  await assert.rejects(action('enable',{confirm:true}))
  await assert.rejects(action('preview',{},{userId:'other'}))
  let plan=await action('preview');assert.equal(plan.created,1);assert.equal(cards.length,0)
  await assert.rejects(action('enable',{nonce:plan.nonce,confirm:false}))
  plan=await action('preview');ticket='two'
  await assert.rejects(action('enable',{nonce:plan.nonce,confirm:true}))
  plan=await action('preview');await action('enable',{nonce:plan.nonce,confirm:true})
  await grant.run(companyId);await grant.run(companyId);assert.equal(cards.length,1)
  ticket='three';await assert.rejects(grant.run(companyId));ticket='two'
  await action('off');await grant.run(companyId);assert.equal((await action('status')).mode,'off')
  await assert.rejects(action('enable',{nonce:plan.nonce,confirm:true}))
})
