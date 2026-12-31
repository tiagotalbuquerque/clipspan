// Start a dedicated, unconfigured dashboard; never inherit the operator's Hermes home.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { directory, pluginHome, serveGroup } from './group.js'
import { hermes } from './hermes.js'

async function main() {
  const [companyId, tenant, approve, ...extra] = process.argv.slice(2)
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(tenant ?? '') ||
    approve !== '--approve' ||
    extra.length
  )
    throw Error('Uso: node dist/connect.js EMPRESA GRUPO --approve')
  process.umask(0o077)
  const root = await directory(pluginHome, companyId, true)
  const token = randomBytes(32).toString('hex')
  const child = spawn(
    process.env.HERMES_PYTHON || 'python',
    [
      '-u',
      '-m',
      'hermes_cli.main',
      'dashboard',
      '--isolated',
      '--host',
      '127.0.0.1',
      '--port',
      '0',
      '--skip-build',
      '--no-open',
    ],
    {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        HOME: root,
        PATH: process.env.PATH,
        TMPDIR: root,
        PYTHONDONTWRITEBYTECODE: '1',
        HERMES_HOME: join(root, companyId + '-' + tenant),
        HERMES_KANBAN_DISPATCH_IN_GATEWAY: '0',
        HERMES_DASHBOARD_SESSION_TOKEN: token,
      },
    },
  )
  let close, timer
  const end = once(child, 'close')
  const stop = () => child.kill('SIGTERM')
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    const port = await new Promise((resolve, reject) => {
      timer = setTimeout(reject, 45000)
      end.then(() => reject(), reject)
      for (const stream of [child.stdout, child.stderr]) {
        let buf = ''
        stream.on('data', (chunk) => {
          buf = (buf + chunk).slice(-8192)
          const hit = /HERMES_DASHBOARD_READY port=(\d+)\s/.exec(buf)
          if (hit) resolve(hit[1])
        })
      }
    })
    clearTimeout(timer)
    const origin = 'http://127.0.0.1:' + port
    const panel = hermes({ baseUrl: origin, token, tenant, board: 'paperclip' })
    await panel.exists()
    close = await serveGroup(pluginHome, { companyId, tenant, origin }, panel)
    console.log(
      'READY local · Grupo autorizado por até uma hora. Volte ao Clipspan. Ctrl+C revoga.',
    )
    timer = setTimeout(stop, 3600000)
    await end
  } finally {
    clearTimeout(timer)
    await close?.()
    stop()
  }
}
main().catch(() => {
  console.error(
    'Conexão indisponível. Confira o Hermes, o diretório privado e a organização. Uso: node dist/connect.js EMPRESA GRUPO --approve',
  )
  process.exitCode = 1
})
