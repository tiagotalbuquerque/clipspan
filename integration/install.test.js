import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'

test('installer refuses a mismatched package before execution and passes an intact local build to the CLI', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'install-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const [pkg] = JSON.parse(
    execFileSync('npm', [
      'pack',
      '--offline',
      '--ignore-scripts',
      '--json',
      '--pack-destination',
      cwd,
    ]),
  )
  const archive = join(cwd, pkg.filename)
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex')
  const marker = join(cwd, 'called')
  writeFileSync(join(cwd, 'paperclipai'), '#!/bin/sh\nprintf "%s\\n" "$@" > called\n', {
    mode: 0o700,
  })
  const run = () =>
    execFileSync('python3', [resolve('install.py'), pkg.filename], {
      cwd,
      stdio: 'pipe',
      env: { PATH: cwd + ':' + process.env.PATH, HOME: cwd },
    })
  writeFileSync(join(cwd, 'SHA256SUMS'), '0'.repeat(64) + '  ' + pkg.filename + '\n')
  assert.throws(run)
  assert.equal(existsSync(marker), false)
  writeFileSync(join(cwd, 'SHA256SUMS'), digest + '  ' + pkg.filename + '\n')
  run()
  const [cmd, verb, path, flag] = readFileSync(marker, 'utf8').split('\n')
  assert.deepEqual([cmd, verb, flag], ['plugin', 'install', '--local'])
  for (const name of ['dist/connect.js', 'dist/worker.js', 'dist/ui/index.js', 'companion/pair.py'])
    assert.ok(existsSync(join(path, name)))
  assert.throws(run)
})
