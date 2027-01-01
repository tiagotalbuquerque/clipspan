import test from 'node:test'
import assert from 'node:assert/strict'
import { cardConsent } from '../src/cards.js'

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
