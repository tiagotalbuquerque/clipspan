import test from 'node:test'
import assert from 'node:assert/strict'
import { clearInherited, splitSource } from '../src/source.js'

test('Codex snapshots qualified skills in original order without exposing them to the gateway', () => {
  const desiredSkills = ['z/repo/example-skill', 'local', 'Owner_2/repo.v1/a', 'z/repo/example-skill']
  const saved = splitSource('codex_local', { ...paths, paperclipSkillSync: { desiredSkills } })
  assert.deepEqual(saved.settings.paperclipSkillSync.desiredSkills, desiredSkills)
  assert.deepEqual({ ...saved.paths, ...clearInherited(saved.settings) }, { ...paths, paperclipSkillSync: null })
})
test('Codex refuses unsafe or malformed qualified identifiers', () => {
  for (const id of ['', '.', '..', '/repo/name', 'a//b', 'a/b/', 'a/./b', 'a/../b', 'a/b/..',
    'a/b', 'a/b/c/d', 'https://host/repo/name', 'file:/repo/name', 'a/b/REDACTED', 'a/***/b',
    'a/b/•••', 'a/b/c\n', 'a/b/\0c', 'a/b/c\t', 'a/b/%2e%2e', 'a\\b\\c', 'a/b/' + 'x'.repeat(252)])
    assert.throws(() => splitSource('codex_local', { ...paths, paperclipSkillSync: { desiredSkills: ['ok', id] } }), /incompatível/, id)
})
test('Codex fast mode and skill selections are retained only for restoration', () => {
  for (const fastMode of [true, false]) for (const desiredSkills of [[], ['paperclip', 'example-skill']]) {
    const options = { fastMode, paperclipSkillSync: { desiredSkills } }
    const saved = splitSource('codex_local', { ...paths, ...options })
    assert.deepEqual(saved.settings, options)
    assert.deepEqual({ ...saved.paths, ...clearInherited(saved.settings) }, { ...paths, paperclipSkillSync: null })
    assert.notEqual(saved.settings.paperclipSkillSync.desiredSkills, desiredSkills)
  }
})
test('reject malformed selections, extra properties and non-Codex skill settings', () => {
  for (const value of [null, [], {}, { desiredSkills: [], token: 'x' }, ...['name', [null], [{}], ['[redacted]'], ['***'], ['../x'], [''], ['x\n'], [123]].map(desiredSkills => ({ desiredSkills }))])
    assert.throws(() => splitSource('codex_local', { ...paths, paperclipSkillSync: value }))
  assert.throws(() => splitSource('codex_local', { ...paths, fastMode: 'false' }))
  assert.throws(() => splitSource('process', { ...paths, command: 'true', paperclipSkillSync: {desiredSkills: []} }))
})
const paths = { instructionsBundleMode: 'managed', instructionsEntryFile: 'AGENTS.md' }
test('Codex settings round-trip but never enter gateway paths', () => {
  const settings = { model: 'gpt-5', cwd: '/lab', timeoutSec: 120, modelReasoningEffort: 'high', sandbox: 'workspace-write', search: false }
  const source = { ...paths, ...settings }
  assert.deepEqual(splitSource('codex_local', source), { paths, settings })
  assert.deepEqual(splitSource('process', { ...paths, command: '/bin/true' }).settings, {command:'/bin/true'})
})
test('Codex keeps a private rollback snapshot of fast mode and skill selection', () => {
  for (const fastMode of [true, false]) {
    const desiredSkills = ['one', 'two']
    const settings = { fastMode, paperclipSkillSync: { desiredSkills } }
    const snapshot = splitSource('codex_local', { ...paths, ...settings })
    const expected = structuredClone(settings)
    desiredSkills.push('later')
    assert.deepEqual(snapshot, { paths, settings: expected })
    assert.throws(() => splitSource('process', { ...paths, command: 'true', ...settings }))
  }
})
test('Codex rejects malformed skill selections and nonboolean fast mode', () => {
  for (const fastMode of ['false', 1, null, {}])
    assert.throws(() => splitSource('codex_local', { ...paths, fastMode }))
  for (const paperclipSkillSync of [null, [], {}, { desiredSkills: [], extra: true },
    ...['one', [null], [1], [{}], [' '], ['***'], ['[REDACTED]'], Array(1)].map(desiredSkills => ({ desiredSkills }))])
    assert.throws(() => splitSource('codex_local', { ...paths, paperclipSkillSync }))
})
test('unsupported, masked or non-roundtrippable settings fail closed', () => {
  for (const extra of [{ env: {} }, { model: '***' }, { cwd: '[REDACTED]' }, { apiKey: 'x' }, { model: {} }, { instructionsBundleMode: 'external' }])
    assert.throws(() => splitSource('codex_local', { ...paths, ...extra }))
  assert.throws(() => splitSource('process', paths))
  assert.throws(() => splitSource('other', paths))
})
