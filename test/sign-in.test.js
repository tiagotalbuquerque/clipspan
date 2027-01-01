import test from 'node:test'
import assert from 'node:assert/strict'

test('blocked popup returns to the same panel once, without persisting the code', async t => {
  const {startSignIn, takeReturn} = await import('../src/sign-in.js')
  const company = crypto.randomUUID(), id = crypto.randomUUID(), state = 'a'.repeat(43), code = 'b'.repeat(32)
  const url = 'https://auth.example.org/login?next=' + encodeURIComponent('/?clipspan='+state)
  const storage = new Map(), ops = []
  let next, user = 'alice'
  const location = {origin:'https://board.example.org',pathname:'/abc/plugins/clipspan',search:'',hash:'',assign:v=>next=v}
  globalThis.window = {open:()=>null, sessionStorage:{setItem:(k,v)=>storage.set(k,v),getItem:k=>storage.get(k),removeItem:k=>storage.delete(k)},
    history:{replaceState:(_,__,v)=>{assert.equal(v,location.pathname);location.hash=''}}}
  globalThis.location = location
  t.after(()=>{delete globalThis.window; delete globalThis.location})
  async function api(path,body) {
    if(path==='auth/get-session') return {user:{id:user}}
    if(path==='cli-auth/me') return {isInstanceAdmin:true}
    if(path.endsWith('/agents')) return [{companyId:company,id,role:'ceo'}]
    if(path.includes('AGENTS.md')) return {isEntryFile:true,content:'test'}
    ops.push(body.params)
    return {data:{begin:{url,state},denied:{cancelled:true},exchange:{renewed:true},prepare:{},status:{paired:true}}[body.params.op]}
  }
  const run = mode=>startSignIn(api,'plugin',company,new AbortController().signal,mode)
  assert.ok((await run('begin')).redirecting)
  assert.equal(next,url)
  assert.equal(ops[0].returnPath,location.pathname)
  const back = (s=state,c=code)=>{location.hash=`#clipspan=${s}.${c}`;return takeReturn()}
  assert.ok(!back('d'.repeat(43)))
  assert.ok(!back(state,'invalid'))
  const result = back()
  assert.equal(location.hash,'')
  assert.equal(storage.size,0)
  assert.ok(!back())
  user='bob'
  await assert.rejects(run(result))
  assert.equal(ops.length,1)
  user='alice'
  assert.ok((await run(result)).paired)
  assert.deepEqual(ops.map(x=>x.op),['begin','exchange','prepare','status'])
  assert.equal(ops[1].code,code)
  window.open=()=>assert.fail('explicit tab should not open a popup')
  await run('tab')
  location.pathname='/other'
  assert.ok(!back())
  location.pathname='/abc/plugins/clipspan'
  assert.ok((await run(back(state,'denied'))).denied)
  assert.equal(ops.at(-1).op,'denied')
  assert.ok(!back())
})

test('pairing reserves a distinct vault reference, refuses overwrites and cannot enable cards', async () => {
  const { pairingConfig } = await import('../src/sign-in.js')
  const company = crypto.randomUUID(), secretId = crypto.randomUUID()
  const choice = {profile:'demo',tenant:'org-'+company,origin:'https://auth.example.org'}
  const cfg = pairingConfig({}, company, choice, secretId)
  assert.deepEqual(cfg.switchKey, {type:'secret_ref',secretId,version:1})
  assert.equal(cfg.enabled,false)
  assert.equal(cfg.dryRun,true)
  assert.equal(cfg.companies[0].mode,'off')
  assert.equal(cfg.switchGateway,'http://127.0.0.1:18642/p/demo')
  for (const previous of [{enabled:true},{switchKey:{}},{token:{}},{companies:[{}]}])
    assert.throws(()=>pairingConfig(previous, company, choice, secretId))
  assert.throws(()=>pairingConfig({},crypto.randomUUID(),choice,secretId))
  const leadership = {...choice,tenant:'finance',authorized:true}
  assert.deepEqual(pairingConfig({},company,leadership,secretId).authorizedGroups,[leadership.tenant])
  assert.throws(()=>pairingConfig({},company,{...choice,tenant:'foreign-'+company},secretId))
  assert.throws(()=>pairingConfig({},company,{...choice,tenant:'diretoria-'+company},secretId))
})

test('an inactive mapping can be suspended only for its own authorized board', async () => {
  const { pairingConfig } = await import('../src/sign-in.js')
  const companyId = crypto.randomUUID(), secret = crypto.randomUUID()
  const prior = {enabled:false, baseUrl:'https://old.example.org', authorizedGroups:['finance'],
    token:{type:'secret_ref',secretId:crypto.randomUUID(),version:1}, companies:[{companyId,tenant:'finance',mode:'off'}]}
  const choice = {profile:'test-ceo',tenant:'finance',origin:'https://auth.example.org',authorized:true}
  const next = pairingConfig(prior,companyId,choice,secret)
  assert.equal(next.token,undefined)
  assert.equal(next.enabled,false)
  assert.notEqual(prior.token.secretId,secret)
  assert.throws(()=>pairingConfig(prior,companyId,{...choice,tenant:'other'},secret))
  assert.throws(()=>pairingConfig(prior,crypto.randomUUID(),choice,secret))
})

test('return requires the same popup, issuer, request and a single code or denial', async () => {
  const { acceptsReturn } = await import('../src/sign-in.js')
  const source = {}, origin = 'https://auth.example.org', state = 's'.repeat(43)
  const data = { type: 'clipspan', state, code: 'x'.repeat(32) }
  const valid = {source, origin, data}
  const accept = event => acceptsReturn(event, source, origin, state)
  assert.ok(accept(valid))
  assert.ok(accept({...valid, data:{...data, code:null}}))
  for (const change of [{source:{}}, {origin:origin+'.invalid'}, {data:null},
    {data:{...data, state:'other'}}, {data:{...data, code:'bad'}}]) assert.ok(!accept({...valid,...change}))
})
