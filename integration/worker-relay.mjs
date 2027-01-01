// Disposable harness only. The extracted worker bytes and UI remain unchanged.
import assert from 'node:assert/strict'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'

export async function prepare(dir, image) {
  const sockets = join(dir, '.clipspan')
  await mkdir(sockets, { mode: 0o700 })
  const entry = join(dir, 'dist/worker.js')
  const worker = join(dir, 'dist/lab-worker.mjs')
  await rename(entry, worker)
  let args = [process.execPath, worker]
  if (image !== null) {
    assert.match(image || '', /^sha256:[a-f0-9]{64}$/, 'Use a verified local image ID')
    assert.equal(process.getuid(), 1000)
    assert.equal(execFileSync('docker', ['image', 'inspect', '--format', '{{.Id}}', image], {encoding:'utf8'}).trim(), image)
    args = ['docker', 'run', '--pull=never', '--rm', '-i', '--name', 'clipspan-lab-' + randomUUID(),
      '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
      '--user=1000:1000', '--memory=384m', '--memory-swap=384m', '--cpus=1', '--pids-limit=48',
      '--mount', `type=bind,src=${worker},dst=/lab/dist/worker.mjs,readonly`,
      '--mount', `type=bind,src=${sockets},dst=/lab/.clipspan,readonly`,
      '--entrypoint=node', image, '/lab/dist/worker.mjs']
  }
  await writeFile(entry, `import {spawn} from 'node:child_process'
const [exe,...args] = ${JSON.stringify(args)}
const child = spawn(exe,args,{stdio:'inherit'})
for (const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>child.kill(signal))
child.on('exit',code=>process.exit(code ?? 1))
`, {flag:'wx'})
}
