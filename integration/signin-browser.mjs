import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from '../.qa-local/node_modules/playwright-core/index.mjs'
import { build } from 'esbuild'

export async function journey({board,issuer,pin,password,peer,plugin,pkg,restart,startModel,mark}) {
  mark('chromium')
  const browser = await chromium.launch({args:['--disable-dev-shm-usage','--no-proxy-server',
    '--host-resolver-rules=MAP hermes.example.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--ignore-certificate-errors-spki-list='+pin]})
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(15000)
    mark('bootstrap')
    await page.goto(board+'/api/health')
    async function api(path, body, method=body?'POST':'GET') {
      const r = await page.request.fetch(board+'/api/'+path,{method,data:body,headers:{Origin:board},maxRedirects:0})
      assert(r.ok())
      return r.json()
    }
    const account = {email:'operator@example.test',password:randomBytes(32).toString('hex')}
    await api('auth/sign-up/email',{...account,name:'operator'})
    await api('auth/sign-in/email',account)
    await api('bootstrap/claim',{})
    assert((await api('cli-auth/me')).isInstanceAdmin)
    const company = async name => (await api('companies',{name,requireBoardApprovalForNewAgents:false})).id
    const id = await company('Example'), other = await company('Other')
    mark('install plugin')
    const {id:key} = await api('plugins/install',{packageName:plugin,isLocalPath:true})
    const settings = async c => (await api(`plugins/${key}/config?companyId=${c}`))?.configJson ?? {}
    const secrets = c => api(`companies/${c}/secrets`)
    const previous = {enabled:false,dryRun:true,baseUrl:'https://previous.example.test',
      companies:[{companyId:id,tenant:'org-'+id,mode:'off'}],authorizedGroups:['org-'+id]}
    await api(`plugins/${key}/config`,{companyId:id,configJson:previous})
    const agent = async c => {
      const {id} = await api(`companies/${c}/agents`,{name:'Director',role:'ceo',adapterType:'process',adapterConfig:{command:'/usr/bin/true'}})
      const path = 'agents/'+id
      for(let i=0;i<20 && (await api(path)).lifecycleState!=='ready';i++) await sleep(750)
      await api(path+'/instructions-bundle/file',{path:'AGENTS.md',content:'Revisar decisões com o conselho.',baseRevisionId:null},'PUT')
      await api(path,{title:'Direção'},'PATCH')
      return id
    }
    mark('fixtures')
    const ceo = await agent(id), second = await agent(other)
    const desiredSkills = ['owner/repo/a','owner/repo/b','owner/repo/c','owner/repo/d','owner/repo/e','owner/repo/f']
    await api('agents/'+ceo,{adapterType:'codex_local',adapterConfig:{model:'gpt-5',modelReasoningEffort:'high',
      fastMode:true,search:false,timeoutSec:60,paperclipSkillSync:{desiredSkills}}},'PATCH')
    const external = await api(`companies/${id}/agents`,{name:'External',role:'general',reportsTo:ceo,
      adapterType:'hermes_gateway',adapterConfig:{apiBaseUrl:'http://127.0.0.1:18977/p/external-peer'}})
    const config = a => api(`agents/${a}/configuration`)
    const original = await config(ceo), outside = await config(external.id), unrelated = await config(second)
    assert.equal(original.adapterType,'codex_local')
    assert.deepEqual(original.adapterConfig.paperclipSkillSync.desiredSkills,desiredSkills)
    const identity = async()=>{
      const a = await api('agents/'+ceo)
      return [a.id,a.role,a.permissions,a.reportsTo,(await api('agents/'+external.id)).reportsTo]
    }
    const initial = await identity()
    const instructions = async()=> (await api(`agents/${ceo}/instructions-bundle/file?path=AGENTS.md`)).content
    const content = await instructions()
    mark('React host')
    // Stock API-only distribution. Supply React, not a bridge, session, action or plugin configuration.
    const react = await build({stdin:{contents:`export {default} from 'react';export {createRoot} from 'react-dom/client'`,
      resolveDir:process.cwd()+'/.qa-local'},bundle:true,write:false,format:'esm'})
    await page.route(board+'/test-shell',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}))
    async function mount() {
      await page.goto(board+'/test-shell')
      await page.evaluate(async ([js,key])=>{
        const map = document.createElement('script')
        map.type='importmap'
        map.textContent=JSON.stringify({imports:{react:URL.createObjectURL(new Blob([js],{type:'text/javascript'}))}})
        document.head.append(map)
        const {default:React,createRoot} = await import('react')
        const {ClipspanPage} = await import(`/_plugins/${key}/ui/index.js`)
        createRoot(document.body.appendChild(document.createElement('div'))).render(React.createElement(ClipspanPage,{context:{}}))
      },[react.outputFiles[0].text,key])
      await page.getByLabel(/Qual organização/).selectOption(id)
    }
    await mount()
    const button = name=>page.getByRole('button',{name,exact:true})
    const click = name=>button(name).click()
    const signin = async()=>{
      const popup = page.waitForEvent('popup')
      await click('Entrar no Hermes')
      const p = await popup
      p.setDefaultTimeout(20000)
      await p.waitForURL(u=>u.origin===issuer)
      return p
    }
    mark('cancel')
    let p = await signin()
    await click('Cancelar')
    await page.getByText('Cancelado.',{exact:true}).waitFor()
    assert(p.isClosed())
    mark('login')
    p = await signin()
    await p.locator('input[type=password]').waitFor()
    assert.equal(new URL(p.url()).origin,issuer)
    mark('consent')
    const consent = async(p,c)=>{
      const login = p.locator('input[type=password]')
      await login.or(p.getByText(c,{exact:true})).first().waitFor()
      if (await login.isVisible()) {
        assert.equal(new URL(p.url()).origin,issuer)
        await p.locator('input:not([type=password]):not([type=hidden]):visible').first().fill('tester')
        await login.fill(password)
        await login.press('Enter')
      }
      await p.getByText(c,{exact:true}).waitFor()
      assert.equal(new URL(p.url()).origin,issuer)
      assert(!(await p.locator('select[name=profile] option').allTextContents()).includes('external-peer'))
      await p.locator('select[name=tenant]').selectOption('org-'+c)
    }
    await consent(p,id)
    await p.getByText('Negar',{exact:true}).click()
    await page.getByText(/Autorização não confirmada/).waitFor()
    assert.equal((await secrets(id)).length,0)
    assert(!(await settings(id)).switchKey)
    console.log('PASS popup cancellation, native login, denial without secret')
    const paired = async()=>{
      await page.getByText(/Perfil test-ceo confirmado|Autorização não confirmada/).waitFor({timeout:200000})
      assert(await page.getByText(/Perfil test-ceo confirmado/).isVisible())
      assert.equal(page.url(),board+'/test-shell')
    }
    async function approve(create) {
      const p = await signin()
      await consent(p,id)
      await p.locator('select[name=profile]').selectOption(create?'new':'test-ceo')
      if(create) await p.locator('[name=name]').fill('test-ceo')
      await p.getByText('Autorizar pareamento').click()
      await paired()
    }
    mark('create and pair')
    await approve(true)
    mark('vault')
    const cfg = await settings(id)
    assert.equal(cfg.switchKey.type,'secret_ref')
    assert.deepEqual((await secrets(id)).map(s=>s.id),[cfg.switchKey.secretId])
    assert.deepEqual(cfg.authorizedGroups,['org-'+id])
    const groups = await api(`plugins/${key}/bridge/action`,{key:'discover-tenants',companyId:id,params:{}})
    assert.deepEqual(groups.data.tenants,cfg.authorizedGroups)
    assert.equal(cfg.enabled,false)
    assert.equal(cfg.companies[0].mode,'off')
    const socket = pkg+'/.clipspan/'+id
    assert((await stat(socket)).isSocket())
    const soul = ()=>readFile(process.env.HOME+'/host/.hermes/clipspan/organizations/'+id+'/.hermes/profiles/test-ceo/SOUL.md','utf8')
    const before = await soul()
    console.log('PASS protected return, isolated creation, vault, identity proof, sync off')
    mark('offline provider')
    await page.getByText(/Provedor indisponível/).waitFor({timeout:3000})
    assert.equal(await button('Revisar migração').count(),0)
    assert.equal((await config(ceo)).configurationRevision,original.configurationRevision)
    console.log('PASS gateway alone cannot enable migration')
    mark('cross-company')
    await page.getByLabel(/Qual organização/).selectOption(other)
    p = await signin()
    await consent(p,other)
    assert(!(await p.locator('select[name=profile] option').allTextContents()).includes('test-ceo'))
    await p.locator('select[name=profile]').selectOption('new')
    await p.locator('[name=name]').fill('test-ceo')
    await p.getByText('Autorizar pareamento').click()
    await page.getByText(/Autorização não confirmada/).waitFor()
    assert.equal((await secrets(other)).length,0)
    assert(!(await settings(other)).switchKey)
    console.log('PASS foreign company cannot claim profile')
    mark('restart')
    await startModel()
    await restart()
    await mount()
    await click('Reconectar')
    await paired()
    assert(!(await page.getByText(/Provedor indisponível/).isVisible()))
    mark('renew')
    await approve(false)
    assert.deepEqual((await settings(id)).switchKey,cfg.switchKey)
    console.log('PASS broker restart, reconnect, existing selection and renewal')
    mark('review')
    await click('Revisar migração')
    await page.getByText(content,{exact:true}).waitFor()
    assert(await button('Migrar CEO').isDisabled())
    await click('Cancelar migração')
    await button('Revisar migração').waitFor()
    assert.equal(await soul(),before)
    assert.equal((await config(ceo)).configurationRevision,original.configurationRevision)
    await click('Revisar migração')
    await page.getByLabel(/Autorizo esta troca/).check()
    mark('switch')
    await click('Migrar CEO')
    await page.getByLabel(/Autorizo a reversão/).waitFor()
    const live = await config(ceo)
    assert.equal(live.adapterType,'hermes_gateway')
    assert.equal(live.adapterConfig.apiBaseUrl,cfg.switchGateway)
    assert.equal(live.adapterConfig.apiKey.secretId,cfg.switchKey.secretId)
    assert(live.adapterConfig.paperclipSkillSync == null && live.adapterConfig.fastMode == null)
    assert.notEqual(live.configurationRevision,original.configurationRevision)
    assert.deepEqual(await identity(),initial)
    assert((await soul()).includes(content))
    mark('cards')
    const {DatabaseSync} = await import('node:sqlite')
    const rows = ()=>{
      const db = new DatabaseSync(process.env.HOME+'/host/.hermes/clipspan/organizations/'+id+'/.hermes/kanban/boards/org-'+id+'/kanban.db',{readOnly:true})
      try {return db.prepare('SELECT id,title,tenant,status,body,assignee FROM tasks').all()} finally {db.close()}
    }
    assert.equal(rows().length,0)
    const issue=await api(`companies/${id}/issues`,{title:'Lab example',status:'backlog',priority:'medium',scope:'board'})
    const jobs=await api(`plugins/${key}/jobs`)
    assert.equal(jobs.length,1)
    async function trigger(){
      const job=`plugins/${key}/jobs/${jobs[0].id}`
      const {runId}=await api(job+'/trigger',{})
      for(let i=0;i<60;i++){
        await sleep(350)
        const list=await api(job+'/runs')
        const run=list.find(x=>x.id===runId)
        if(run && !['pending','queued','running'].includes(run.status)){
          assert.equal(run.status,'succeeded')
          return
        }
      }
      throw Error('job timeout')
    }
    await click('Prévia dos cartões')
    await click('Cancelar prévia')
    assert.equal(rows().length,0)
    mark('cards approval')
    await click('Prévia dos cartões')
    await page.getByText(/Criações: 1/).waitFor()
    await click('Autorizar sincronização neste quadro')
    await page.getByText(/Sincronização autorizada:/).waitFor()
    mark('cards job')
    await trigger()
    assert.equal(rows().length,1)
    assert.equal(rows()[0].tenant,'org-'+id)
    assert.equal(rows()[0].title,issue.title)
    const [initialCard]=rows()
    assert.equal(initialCard.status,'triage')
    await api('issues/'+issue.id,{status:'done',description:'Lab completed'},'PATCH')
    await trigger()
    const [completed]=rows()
    assert.equal(completed.id,initialCard.id)
    assert.equal(completed.status,'done')
    assert.equal(completed.assignee,null)
    assert.match(completed.body,/ · done\n\nLab completed$/)
    await trigger()
    assert.deepEqual(rows(),[completed])
    console.log('PASS job triage to done with changed body, same unassigned ID, replay unchanged')
    await click('Desligar cartões')
    await button('Prévia dos cartões').waitFor()
    await api('issues/'+issue.id,{title:'Not copied'},'PATCH')
    await trigger()
    assert.equal(rows()[0].title,issue.title)
    console.log('PASS dedicated board preview, cancellation, explicit approval and off')
    mark('stale tab revoke')
    const operator = (await api('auth/get-session')).user.id
    const denied = await page.request.post(`${board}/api/plugins/${key}/bridge/action`,{
      headers:{Origin:board},data:{key:'hermes-signin',companyId:id,params:{companyId:id,operator,origin:board,op:'revoke'}}})
    assert(!denied.ok() || !(await denied.json()).data?.revoked)
    assert((await stat(socket)).isSocket())
    console.log('PASS active CEO protected from stale tab revocation')
    mark('resume after migration')
    await restart()
    await mount()
    await click('Reconectar')
    await paired()
    await page.getByLabel(/Autorizo a reversão/).waitFor()
    mark('undo')
    await page.getByLabel(/Autorizo a reversão/).check()
    await click('Reverter migração')
    await page.getByText(/Adaptador e SOUL.md restaurados/).waitFor()
    const restored = await config(ceo)
    assert.notEqual(restored.configurationRevision,live.configurationRevision)
    assert.equal(restored.adapterType,original.adapterType)
    assert.deepEqual(restored.adapterConfig,original.adapterConfig)
    assert.equal(await instructions(),content)
    assert.equal(await soul(),before)
    assert.deepEqual(await identity(),initial)
    console.log('PASS review, same codex_local CEO, instructions, six skills, conditional undo')
    mark('revoke')
    await click('Revogar consentimento')
    await page.getByText('Consentimento revogado.').waitFor()
    assert.equal((await secrets(id)).length,0)
    assert(!(await settings(id)).switchKey)
    await assert.rejects(stat(socket),{code:'ENOENT'})
    await click('Reconectar')
    await page.getByText(/Autorização não confirmada/).waitFor()
    mark('fresh consent to existing profile')
    await approve(false)
    const replacement = await settings(id)
    assert.notEqual(replacement.switchKey.secretId,cfg.switchKey.secretId)
    assert.equal((await secrets(id)).length,1)
    assert.equal(await soul(),before)
    await click('Revogar consentimento')
    await page.getByText('Consentimento revogado.').waitFor()
    assert.equal((await secrets(id)).length,0)
    console.log('PASS fresh credential for existing profile, no stale references')
    for (const [a,old] of [[second,unrelated],[external.id,outside]]) {
      const now = await config(a)
      assert.equal(now.configurationRevision,old.configurationRevision)
      assert.deepEqual(now.adapterConfig,old.adapterConfig)
    }
    assert.equal(await readFile(peer+'/SOUL.md','utf8'),'Perfil externo intacto')
    assert.equal(await readFile(peer+'/config.yaml','utf8'),'{}\n')
    assert.deepEqual(await settings(id),previous)
    console.log('PASS revocation, external agent and profile preserved')
    assert.equal(rows().length,1)
    assert.equal((await api(`companies/${id}/issues`)).length,1)
    console.log('PASS one synthetic card only; no duplicates or writes after off')
    mark('uninstall')
    await api(`plugins/${key}`,undefined,'DELETE')
    assert(!(await api('plugins')).some(item=>item.id===key && item.status==='ready'))
    assert.deepEqual((await config(ceo)).adapterConfig,original.adapterConfig)
    assert.deepEqual(await identity(),initial)
    assert.equal(await instructions(),content)
    console.log('PASS Paperclip uninstall without purge, CEO intact')
  } finally { await browser.close() }
}
