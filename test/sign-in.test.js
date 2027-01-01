import test from 'node:test'
import assert from 'node:assert/strict'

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
  const leadership = {...choice,tenant:'diretoria-'+company}
  assert.deepEqual(pairingConfig({},company,leadership,secretId).authorizedGroups,[leadership.tenant])
  assert.throws(()=>pairingConfig({},company,{...choice,tenant:'foreign-'+company},secretId))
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
