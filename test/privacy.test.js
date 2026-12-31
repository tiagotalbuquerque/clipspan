import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('setup has no assumed job title or automatic roster', () => {
  const ui = readFileSync(new URL('../src/ui.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(
    ui.match(/chief|agentes hermes gateway cadastrados|comandar a equipe por voz/i)?.[0] ?? '',
    /./,
  )
  assert.equal(ui.includes('agents.map((x) => x.name).join'), false)
  assert.equal(ui.includes('api(`companies/${id}/agents`).catch'), false)
})
