import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { privateSocket } from './local-authority.js'

// The adapter and worker share a network namespace. The Unix socket, not a Docker
// address or host bearer, crosses the namespace boundary. No arbitrary upstream.
export async function serveRoute(home) {
  const socketPath = await privateSocket(home,'signin')
  const server = createServer((req,res) => {
    const key = req.headers.authorization
    if (req.headers.origin || req.headers.host !== '127.0.0.1:18642' ||
        !/^Bearer [0-9a-f]{64}$/.test(key || '') || !['GET','POST'].includes(req.method) ||
        !/^\/p\/[a-z][a-z0-9_-]{0,62}\/v1\/(?:models|runs(?:\/[A-Za-z0-9_-]+(?:\/events|\/stop)?)?)$/.test(req.url)) {
      res.writeHead(403).end()
      return
    }
    const upstream = request({socketPath, method:req.method, path:req.url, agent:false,
      headers:{authorization:key, 'content-type':'application/json'}, signal:AbortSignal.timeout(1800000)}, response => {
      res.writeHead(response.statusCode, {'content-type':response.headers['content-type'] ?? 'application/json',
        'cache-control':'no-store'})
      response.on('error', () => res.destroy())
      response.pipe(res)
    })
    upstream.on('error', () => res.headersSent ? res.destroy() : res.writeHead(503).end())
    res.on('close', () => upstream.destroy())
    req.on('error', () => upstream.destroy())
    req.pipe(upstream)
  })
  server.listen(18642,'127.0.0.1')
  await once(server,'listening')
  server.unref()
  return server
}
