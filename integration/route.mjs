import { serveRoute } from '../src/route.js'
const server = await serveRoute(process.argv[2])
server.ref()
console.log('READY')
