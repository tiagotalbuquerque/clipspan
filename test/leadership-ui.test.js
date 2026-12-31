import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { runInNewContext } from 'node:vm'

test('mount is inert, inspect is explicit, confirmation must be checked', async () => {
  const { outputFiles } = await build({
    entryPoints: ['src/leadership-step.jsx'],
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'cjs',
    external: ['react'],
  })
  const module = { exports: {} }
  const state = []
  let cursor = 0
  const React = {
    Fragment: 'fragment',
    createElement: (tag, props, ...children) => ({ tag, props, children }),
    useState(initial) {
      const n = cursor++
      if (!(n in state)) state[n] = initial
      return [state[n], (value) => (state[n] = value)]
    },
    useEffect: () => {},
    useRef: () => ({ current: true }),
  }
  runInNewContext(outputFiles[0].text, { module, require: () => React })
  const calls = []
  const api = async (path, { params }) => {
    calls.push(params.op)
    return {
      data: {
        source: 'direcao',
        ...(params.op === 'existing' ? { profiles: ['direcao'] } : {}),
        ...(params.op === 'preview' ? { ticket: 'one', kind: 'linked' } : {}),
      },
    }
  }
  function render() {
    cursor = 0
    const tree = module.exports.LeadershipStep({ companyId: 'org', plugin: 'clipspan', api })
    const nodes = []
    function visit(node) {
      if (node?.tag) {
        nodes.push(node)
        node.children.forEach(visit)
      }
    }
    visit(tree)
    return nodes
  }
  const button = () => render().find((n) => n.tag === 'button')
  assert.equal(render().filter((n) => n.tag === 'input' || n.tag === 'select').length, 0)
  assert.deepEqual(calls, [])
  await button().props.onClick()
  assert.deepEqual(calls, ['inspect'])
  await button().props.onClick()
  assert.deepEqual(calls, ['inspect', 'existing'])
  await button().props.onClick()
  assert.equal(button().props.disabled, true)
  render()
    .find((n) => n.tag === 'input')
    .props.onChange({ target: { checked: true } })
  assert.equal(button().props.disabled, false)
  await button().props.onClick()
  assert.deepEqual(calls, ['inspect', 'existing', 'preview', 'confirm'])
})
