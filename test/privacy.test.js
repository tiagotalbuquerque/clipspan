import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'

const fixture = 'synthetic-owner-482'
// Local release checks supply one literal per line. Never log matching values.
const input = process.env.CLIPSPAN_PRIVATE_NAMES
const localNames = input?.split(/\r?\n/).map(s => s.trim()).filter(Boolean) ?? []
if (input !== undefined && !localNames.length) throw new Error('Empty privacy list')
const names = [fixture, ...localNames]

function countMatches(text, terms) {
  const lower = text.toLowerCase()
  return terms.reduce((count, term) => count + lower.split(term.toLowerCase()).length - 1, 0)
}

test('privacy scan counts synthetic names in paths and contents literally', () => {
  assert.equal(countMatches(`package/${fixture}\0${fixture.toUpperCase()}`, [fixture]), 2)
  assert.equal(countMatches('demoXprofile demo.profile', ['demo.profile']), 1)
})

if (localNames.length) test('local privacy check covers tracked and non-ignored files', () => {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8' })
    .split('\0').filter(Boolean)
  assert.ok(files.length > 0)
  let hits = 0
  for (const path of files) hits += countMatches(path + '\0' + readFileSync(path, 'utf8'), localNames)
  assert.equal(hits, 0)
})

test('profile policy has no installation-specific role', () => {
  for (const path of ['src/ui.jsx', 'src/operator.js', 'src/switch-agent.js', 'companion/create.py']) {
    assert.equal(countMatches(readFileSync(path, 'utf8'), names), 0, path)
  }
})

test('distribution contains no private profile name in paths or contents', (t) => {
  let archive = process.env.CLIPSPAN_TEST_PACKAGE
  if (!archive) {
    const dir = mkdtempSync(join(tmpdir(), 'clipspan-privacy-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const name = execFileSync('npm', ['pack', '--silent', '--pack-destination', dir], { encoding: 'utf8' }).trim().split('\n').at(-1)
    archive = join(dir, name)
  }
  const tar = gunzipSync(readFileSync(archive)).toString('latin1')
  for (const path of ['dist/ui/index.js', 'dist/ui/operator.js', 'dist/worker.js', 'companion/create.py', 'companion/pair.py']) {
    assert.ok(tar.includes(`package/${path}\0`), path)
  }
  assert.equal(countMatches(tar, names), 0)
})

test('setup has no assumed job title or automatic roster', () => {
  const ui = readFileSync(new URL('../src/ui.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(
    ui.match(/chief|agentes hermes gateway cadastrados|comandar a equipe por voz/i)?.[0] ?? '',
    /./,
  )
  assert.equal(ui.includes('agents.map((x) => x.name).join'), false)
  assert.equal(ui.includes('api(`companies/${id}/agents`).catch'), false)
})
