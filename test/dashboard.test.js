import test from 'node:test'
import assert from 'node:assert/strict'
import { dashboardAddress } from '../src/dashboard.js'
import { readFileSync } from 'node:fs'

test('dashboard link preserves HTTPS mount and shows the real destination', () => {
  assert.deepEqual(dashboardAddress('https://EXAMPLE.org:9120/hermes/'), {
    href: 'https://example.org:9120/hermes/', origin: 'https://example.org:9120', local: false,
  })
  for (const host of ['localhost', '127.0.0.1', '[::1]'])
    assert.equal(dashboardAddress(`http://${host}:9119`).local, true)
})

test('no link for remote HTTP, ambiguous addresses, credentials or API endpoints', () => {
  for (const input of ['', 'javascript:void(0)', 'https://', 'http://100.64.0.1:9120',
    'http://localhost.example.org', 'https://a:b@example.org', 'https://example.org/?key=x',
    'https://example.org/#x', 'https://example.org/api/', 'https://example.org/auth/native/authorize',
    'https://example.org/%61pi', 'https://example.org/../foo', 'https://example.org\\other']) {
    const result = dashboardAddress(input)
    assert.equal(result.href, undefined)
    if (input) assert.ok(result.error && !result.error.includes(input))
  }
})

test('sign-in is isolated navigation, not a form, worker action or credential exchange', () => {
  const ui = readFileSync(new URL('../src/ui.jsx', import.meta.url), 'utf8')
  const login = ui.slice(ui.indexOf('function DashboardLogin'), ui.indexOf('function Organization'))
  assert.match(login, /Entrar no Hermes/)
  assert.match(login, /href=\{href\}[^>]*target="_blank"[^>]*rel="noopener noreferrer"/)
  assert.doesNotMatch(login, /<input|fetch\(|api\(|postMessage|onClick|localStorage/)
  assert.match(ui, /if \(!advanced\) return[^}]+api\(`companies\/\$\{id\}\/secrets`/)
  assert.match(ui, /baseUrl: e.target.value,\s*secret: ''/)
})
