// Only bundled into the disposable test installation, never the distributed worker.
import { request } from 'node:http'
import { fileURLToPath } from 'node:url'
import { createIsolatedProfile } from '../src/leadership.js'
export const leadership = (ctx) => ({
  async open({ context, base, readOnly }) {
    const rpc = (method) => (scope) =>
      new Promise((resolve, reject) => {
        const req = request(
          {
            socketPath: fileURLToPath(new URL('../lab.sock', import.meta.url)),
            path: '/',
            method: 'POST',
            signal: AbortSignal.timeout(12000),
          },
          (res) => {
            let body = ''
            res
              .on('data', (c) => (body += c))
              .on('error', reject)
              .on('end', () => {
                try {
                  if (res.statusCode !== 200) throw Error()
                  resolve(JSON.parse(body))
                } catch (e) {
                  reject(e)
                }
              })
          },
        )
        req.on('error', reject)
        req.end(JSON.stringify({ method, base, actor: context?.actor?.userId, readOnly, scope }))
      })
    return {
      ...Object.fromEntries(
        [
          'authorize',
          'profiles',
          'instructions',
          'plan',
          'probe',
          'review',
          'authorizeTransition',
          'transition',
          'reconciled',
        ].map((m) => [m, rpc(m)]),
      ),
      async create(scope) {
        if ((await rpc('reserve')(scope)) !== true) throw Error()
        return createIsolatedProfile(ctx, base, scope.profile)
      },
    }
  },
})
