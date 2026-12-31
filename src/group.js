import { randomUUID } from 'node:crypto'
import { createServer, request } from 'node:http'
import { lstat, mkdir, chmod } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const group = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/
const operations = ['exists', 'list', 'create', 'update', 'ensureBoard']
export const pluginHome = fileURLToPath(new URL('../', import.meta.url))

async function privatePath(path, type) {
  const stat = await lstat(path)
  if (!stat[type]() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('Acesso local inseguro')
}
export async function directory(home, companyId, create = false) {
  if (!uuid.test(companyId)) throw Error('Organização inválida')
  const dir = join(home, '.clipspan')
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 })
  await privatePath(dir, 'isDirectory')
  if (Buffer.byteLength(join(dir, companyId + '.g')) > 107) throw Error('Use um caminho mais curto')
  return dir
}
function valid({ tenant, origin, grant }) {
  return (
    typeof tenant === 'string' &&
    group.test(tenant) &&
    uuid.test(grant) &&
    /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin) &&
    new URL(origin).origin === origin
  )
}
async function json(stream, limit) {
  let body = ''
  stream.setEncoding('utf8')
  for await (const part of stream) {
    body += part
    if (body.length > limit) throw Error('Resposta local grande demais')
  }
  return JSON.parse(body)
}
// One trusted Unix account. No generic HTTP forwarding, credentials or arbitrary board names.
export async function serveGroup(home, scope, panel) {
  const { companyId, tenant, origin } = scope
  const offer = { tenant, origin, grant: randomUUID() }
  if (!valid(offer)) throw Error('Grupo ou painel inválido')
  const path = join(await directory(home, companyId, true), companyId + '.g')
  const expires = performance.now() + 3600000
  const server = createServer(async (req, res) => {
    try {
      const body = await json(req, 1024 * 1024)
      if (
        req.method !== 'POST' ||
        req.url !== '/' ||
        body.companyId !== companyId ||
        performance.now() >= expires
      )
        throw Error()
      let result = offer
      if (body.op !== 'offer') {
        if (
          body.grant !== offer.grant ||
          body.tenant !== tenant ||
          body.origin !== origin ||
          !operations.includes(body.op) ||
          !Array.isArray(body.args)
        )
          throw Error()
        result = await panel[body.op](...body.args)
      }
      res.end(JSON.stringify({ result }))
    } catch {
      res.writeHead(403).end()
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, resolve)
  })
  await chmod(path, 0o600)
  let stopped = false
  return async () => {
    if (stopped) return
    stopped = true
    await new Promise((resolve) => server.close(resolve))
  }
}
async function call(home, body) {
  const socketPath = join(await directory(home, body.companyId), body.companyId + '.g')
  await privatePath(socketPath, 'isSocket')
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        method: 'POST',
        agent: false,
        signal: AbortSignal.timeout(body.op === 'offer' ? 1500 : 35000),
      },
      async (res) => {
        try {
          if (res.statusCode !== 200) throw Error('Permissão local indisponível')
          resolve((await json(res, 16 * 1024 * 1024)).result)
        } catch (e) {
          res.destroy()
          reject(e)
        }
      },
    )
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}
export async function groupOffer(home, companyId) {
  const { tenant, origin, grant } = await call(home, { companyId, op: 'offer' })
  if (!valid({ tenant, origin, grant })) throw Error()
  return { tenant, origin, grant }
}
export function groupClient(home, companyId, cfg, tenant) {
  const scope = { companyId, tenant, origin: cfg.baseUrl, grant: cfg.localGrant }
  return Object.fromEntries(
    operations.map((op) => [
      op,
      async (...args) => {
        if (
          !valid(scope) ||
          cfg.token ||
          cfg.authorizedGroups?.length !== 1 ||
          cfg.authorizedGroups[0] !== tenant
        )
          throw Error()
        return call(home, { ...scope, op, args })
      },
    ]),
  )
}
