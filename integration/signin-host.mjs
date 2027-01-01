import { execFileSync, spawn } from 'node:child_process'
import { createServer, connect } from 'node:net'
import { createServer as tlsServer } from 'node:tls'
import { createHash, randomBytes, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { journey } from './signin-browser.mjs'

const [python, image] = process.argv.slice(2)
const lab = process.env.HOME, qa = resolve('.qa-local'), pkg = lab+'/p', host = lab+'/host'
assert(lab.startsWith(qa+'/j') && lab === process.env.TMPDIR && process.getuid() !== 0)
process.umask(0o077)
const address = '127.0.0.1', children = [], servers = []
const path = process.env.PATH
const env = { HOME:host, TMPDIR:host, PATH:path, HERMES_HOME:host+'/.hermes', PYTHONDONTWRITEBYTECODE:'1',
  PYTHONPATH:qa+'/hermes-clean', HERMES_RUNTIME_DIR:qa+'/consent-tools', UV_CACHE_DIR:qa+'/consent-cache',
  HERMES_KANBAN_DISPATCH_IN_GATEWAY:'0' }
const password = randomBytes(32).toString('hex')
async function listen(server, port=0) {
  servers.push(server)
  server.listen(port,address)
  await once(server,'listening')
  return server.address().port
}
async function free(port) {
  const s = createServer(), n = await listen(s,port)
  await new Promise(done=>s.close(done))
  return n
}
function tunnel(target) {
  return client => {
    const upstream = connect(target)
    client.on('error',()=>upstream.destroy())
    upstream.on('error',()=>client.destroy())
    upstream.pipe(client).pipe(upstream)
  }
}
function launch(cmd, args, cwd, vars) {
  const p = spawn(cmd,args,{cwd,env:vars,stdio:['ignore','pipe','ignore']})
  p.stdout.on('data', chunk=>{ if (String(chunk).includes('BOARD_READY')) p.ready = true })
  children.push(p)
  return p
}
async function stop(p) {
  if (!p || p.exitCode !== null || p.signalCode) return
  const end = once(p,'close')
  p.kill()
  const timer = setTimeout(()=>p.kill('SIGKILL'),35000)
  try { await end } finally { clearTimeout(timer) }
}
async function wait(p, test) {
  for (let i=0;i<900;i++) {
    assert(p.exitCode === null && !p.signalCode)
    if (await test()) return
    await sleep(100)
  }
  throw Error('startup')
}
let step = 'preflight', broker, container
try {
  await free(18642)
  const port = await free(), apiPort = await free(), modelPort = await free()
  async function startModel() {
    const bin = qa+'/llama'
    const llama = launch(bin+'/llama-server',['-m',qa+'/stories.gguf','-a','stories','-c','512','-t','1','-np','1',
      '--host',address,'--port',String(modelPort),'--chat-template','chatml'],lab,
      {HOME:lab,PATH:path,LD_LIBRARY_PATH:bin+'/usr/lib/x86_64-linux-gnu'})
    await wait(llama,()=>fetch(`http://${address}:${modelPort}/health`).then(r=>r.ok,()=>false))
  }
  const board = `http://${address}:${port}`
  const peer = env.HERMES_HOME+'/profiles/external-peer'
  await mkdir(peer,{recursive:true})
  await writeFile(peer+'/SOUL.md','Perfil externo intacto')
  await writeFile(peer+'/config.yaml','{}\n')
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=hermes.example.test',
    '-addext','subjectAltName=DNS:hermes.example.test','-keyout','key','-out','cert'],{cwd:lab,stdio:'ignore'})
  const cert = await readFile(lab+'/cert')
  const pin = createHash('sha256').update(new X509Certificate(cert).publicKey.export({type:'spki',format:'der'})).digest('base64')
  const tls = tlsServer({key:await readFile(lab+'/key'),cert},tunnel({host:address,port:apiPort}))
  const issuer = 'https://hermes.example.test:'+await listen(tls)
  const service = [pkg+'/companion/install.py',issuer,board,pkg+'/.clipspan','--local-model',String(modelPort),'stories']
  async function restart() {
    await stop(broker)
    const socket = pkg+'/.clipspan/signin'
    const old = await stat(socket).catch(()=>null)
    broker = launch(python,service,host,env)
    await wait(broker,async()=>{
      const next = await stat(socket).catch(()=>null)
      return next?.isSocket() && next.ctimeMs !== old?.ctimeMs
    })
  }
  step = 'install'
  await restart()
  step = 'dashboard'
  const panel = launch(python,['-m','hermes_cli.main','dashboard','--isolated','--host',address,'--port',String(apiPort),'--no-open','--skip-build'],host,
    {...env,HERMES_DASHBOARD_PUBLIC_URL:issuer,HERMES_DASHBOARD_BASIC_AUTH_USERNAME:'tester',
      HERMES_DASHBOARD_BASIC_AUTH_PASSWORD:password,HERMES_DASHBOARD_BASIC_AUTH_SECRET:randomBytes(32).toString('hex')})
  await wait(panel,()=>fetch(`http://${address}:${apiPort}/login`,{redirect:'manual'}).then(()=>true,()=>false))
  step = 'board'
  const pc = lab+'/pc', modules = qa+'/pc/node_modules', script = resolve('integration/signin-board.mjs')
  await mkdir(pc)
  let server
  if (!image) {
    server = launch(process.execPath,['--max-old-space-size=512',script,pc,modules,'-',String(port)],pc,{HOME:pc,TMPDIR:pc,PATH:path})
  } else {
    assert.match(image,/^sha256:[a-f0-9]{64}$/)
    container = process.argv[4]
    assert.match(container,/^clipspan-test-[a-f0-9]{32}$/)
    const mount = (src,dst,ro=true)=>['--mount',`type=bind,src=${src},dst=${dst}${ro?',readonly':''}`]
    server = launch('docker',['run','--rm','--pull=never','--network=none','--read-only','--cap-drop=ALL',
      '--security-opt=no-new-privileges','--pids-limit=192','--memory=1900m','--memory-swap=1900m','--cpus=2',
      '--user='+process.getuid()+':'+process.getgid(),'--name',container,'--label','clipspan.lab='+container,
      '--tmpfs','/tmp:rw,nosuid,nodev,size=128m',
      ...mount(pc,'/test',false),...mount(modules,'/lab/node_modules'),...mount(script,'/lab/board.mjs'),...mount(pkg,'/package'),
      '-w','/test','--entrypoint=/usr/bin/env',image,'-i','PATH=/usr/local/bin:/usr/bin:/bin','HOME=/test','TMPDIR=/test',
      'node','--max-old-space-size=512','/lab/board.mjs','/test','/lab/node_modules','/test/browser',String(port)],pc,{HOME:pc,PATH:path})
    await listen(createServer(tunnel({path:pc+'/browser'})),port)
  }
  await wait(server,()=>server.ready)
  console.log('PASS stock server', image?'docker':'native')
  await journey({board,issuer,pin,password,peer,plugin:image?'/package':pkg,pkg,restart,startModel,mark:s=>{step=s}})
  step = 'maintenance'
  await stop(panel)
  await stop(broker)
  const maintenance = action => execFileSync(python,[...service,'--action',action],{cwd:host,env,stdio:'pipe',timeout:75000})
  maintenance('update')
  await restart()
  await stop(broker)
  step = 'host remove'
  maintenance('remove')
  await assert.rejects(stat(env.HERMES_HOME+'/plugins/clipspan'),{code:'ENOENT'})
  assert.equal(await readFile(peer+'/SOUL.md','utf8'),'Perfil externo intacto')
  assert.equal(await readFile(peer+'/config.yaml','utf8'),'{}\n')
  console.log('PASS offline host refresh, restart, disable and archive')
  console.log('PASS journey complete',image?'docker':'native')
} catch (error) {
  console.error('FAIL',step,error.name,error.stack?.match(/signin-(?:browser|host).mjs:\d+/g)?.join(','))
  process.exitCode=1
} finally {
  if (container) { try { execFileSync('docker',['stop','-t','20',container],{stdio:'ignore',timeout:30000}) } catch {process.exitCode=1} }
  for (const p of children.reverse()) await stop(p)
  for (const s of servers) s.close()
}
