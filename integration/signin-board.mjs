// Stock server + worker in one namespace. Only the browser transport crosses out.
import { randomBytes } from 'node:crypto'
import { createServer, connect } from 'node:net'
import { once } from 'node:events'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const [home, modules, bridge, port] = process.argv.slice(2)
assert(home && process.env.HOME === home && !process.env.DATABASE_URL && !process.env.PAPERCLIP_HOME)
assert.equal(process.versions.node.split('.')[0], '24')
process.umask(0o077)
Object.assign(process.env, {
  PAPERCLIP_HOME: join(home, '.paperclip'), HOST: '127.0.0.1', PORT: port,
  SERVE_UI: 'false', PAPERCLIP_DEPLOYMENT_MODE: 'authenticated',
  BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
  PAPERCLIP_AGENT_JWT_SECRET: randomBytes(32).toString('hex'),
  HEARTBEAT_SCHEDULER_ENABLED: 'false',
})
const { startServer } = await import(modules + '/@paperclipai/server/dist/index.js')
const app = await startServer()
assert.equal(app.host, '127.0.0.1')
assert.equal(String(app.listenPort), port)
if (bridge !== '-') {
  const relay = createServer(client => {
    const server = connect(app.listenPort, '127.0.0.1')
    server.on('error', () => client.destroy())
    client.on('error', () => server.destroy())
    client.pipe(server).pipe(client)
  }).listen(bridge)
  await once(relay, 'listening')
}
process.on('SIGTERM', async () => { await app.shutdown(); process.exit(0) })
process.stdout.write('\nBOARD_READY\n')
