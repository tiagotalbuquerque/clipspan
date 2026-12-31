import { createHash } from 'node:crypto'

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const rank = new Map([
  ['low', -1],
  ['medium', 0],
  ['high', 1],
  ['critical', 2],
])
const stages = new Map([
  ['backlog', 'triage'],
  ['todo', 'ready'],
  ['in_progress', 'ready'],
  ['in_review', 'review'],
  ['blocked', 'blocked'],
  ['done', 'done'],
  ['cancelled', 'done'],
])
const inbound = new Map([
  ['triage', 'backlog'],
  ['todo', 'todo'],
  ['ready', 'todo'],
  ['blocked', 'blocked'],
  ['review', 'in_review'],
  ['done', 'done'],
])
const priority = (n) => (n < 0 ? 'low' : n === 0 ? 'medium' : n === 1 ? 'high' : 'critical')
const header = (x) =>
  `Paperclip · ${x.identifier || x.id} · ${x.status}${x.projectName || x.projectId ? ' · ' + (x.projectName || x.projectId) : ''}`.replace(
    /[\r\n]/g,
    ' ',
  )
const project = (x) => ({
  title: x.title,
  body: header(x) + '\n\n' + (x.description ?? ''),
  priority: rank.get(x.priority),
  status: stages.get(x.status),
})
const fields = ['title', 'body', 'status', 'priority']
const snapshot = (x) => Object.fromEntries(fields.map((k) => [k, digest(x[k] ?? null)]))
const changed = (patch) => Object.keys(patch).length > 0
function index(rows) {
  const map = new Map()
  for (const x of rows) {
    if (
      typeof x.id !== 'string' ||
      !x.id ||
      map.has(x.id) ||
      typeof x.title !== 'string' ||
      !x.title.trim()
    )
      throw Error('Invalid or duplicate record')
    map.set(x.id, x)
  }
  return map
}
function validateCard(x) {
  return !x.assignee && inbound.has(x.status) && Number.isInteger(x.priority)
}
function validateIssue(x) {
  return stages.has(x.status) && rank.has(x.priority)
}

// Keep fingerprints, not private descriptions. A lost create response is ambiguous:
// never guess by matching titles or retry a non-idempotent host mutation.
export async function sync({ p, h, load, save, dryRun = true, mode = 'observe', tenant, companyId }) {
  const report = { created: 0, updated: 0, unchanged: 0, conflicts: [], errors: [] }
  if (mode === 'off') return report
  if (!['observe', 'bidirectional'].includes(mode) || !tenant || !companyId) throw Error('Invalid route')
  const prior = await load()
  const state = prior ?? { v: 1, tenant, companyId, links: [], ignored: [], mode: 'observe' }
  if (
    state.v !== 1 ||
    state.tenant !== tenant ||
    state.companyId !== companyId ||
    !Array.isArray(state.links) ||
    !Array.isArray(state.ignored)
  )
    throw Error('Incompatible routing state')
  const creationKey = (pair) => 'clipspan:' + digest([companyId, tenant, { p: pair.p, h: pair.h }])
  const live = dryRun === false
  const writable = mode === 'bidirectional' && state.mode === 'bidirectional' && !!prior
  const persist = async () => {
    if (live) await save(structuredClone(state))
  }
  const [issues, cards] = await Promise.all([p.list(), h.list()])
  if (issues.some((x) => x.companyId != null && x.companyId !== companyId))
    throw Error('Company mismatch')
  const left = index(issues),
    right = index(cards.filter((x) => x.tenant === tenant))
  if (state.pending) {
    const b = right.get(state.pending.h)
    const matches = issues.filter((x) => x.originId === creationKey(state.pending))
    if (
      !b ||
      matches.length !== 1 ||
      !validateCard(b) ||
      matches[0].title !== b.title ||
      (matches[0].description ?? '') !== (b.body ?? '') ||
      matches[0].priority !== priority(b.priority) ||
      matches[0].status !== inbound.get(b.status)
    ) {
      report.errors.push({ ...state.pending, reason: 'ambiguous-create' })
      return report
    }
    state.links.push({ p: matches[0].id, h: b.id, base: snapshot(b), pStatus: matches[0].status })
    delete state.pending
    await persist()
  }
  const conflict = (a, b, reason) => report.conflicts.push({ p: a, h: b, reason })
  const linkedP = new Set(),
    linkedH = new Set(state.ignored)
  function track(a, b) {
    if (linkedP.has(a) || linkedH.has(b)) throw Error('Duplicate binding')
    linkedP.add(a)
    linkedH.add(b)
  }
  for (const link of state.links) track(link.p, link.h)
  for (const link of state.links) {
    let a = left.get(link.p),
      b = right.get(link.h)
    // A skipped or failed promotion must stay outbound-only across subsequent runs.
    if (!writable) link.needsBaseline = true
    const reject = (reason) => conflict(link.p, link.h, reason)
    if (!a || !b) {
      reject('missing-peer')
      continue
    }
    if (!validateCard(b) || !validateIssue(a)) {
      reject('assigned-or-unsupported')
      continue
    }
    const target = project(a),
      now = snapshot(target),
      local = snapshot(b),
      toP = {},
      toH = {}
    let problem = ''
    for (const key of fields) {
      if (now[key] === local[key]) continue
      const pc = link.base[key] !== now[key] || (key === 'status' && link.pStatus !== a.status),
        hc = link.base[key] !== local[key]
      if (link.needsBaseline || !hc) {
        toH[key] = target[key]
        continue
      }
      if (pc) {
        problem = `both-edited:${key}`
        break
      }
      if (key === 'body') {
        const prefix = header(a) + '\n\n'
        if (!b.body?.startsWith(prefix)) {
          problem = 'metadata-edited'
          break
        }
        toP.description = b.body.slice(prefix.length)
      } else if (key === 'status') {
        if (
          a.status === 'cancelled' ||
          a.status === 'in_review' ||
          (a.status === 'in_progress' && b.status === 'done')
        ) {
          problem = 'requires-paperclip'
          break
        }
        toP.status = inbound.get(b.status)
      } else if (key === 'priority') toP.priority = priority(b.priority)
      else toP.title = b.title
    }
    if (problem) {
      reject(problem)
      continue
    }
    if (!changed(toP) && !changed(toH)) {
      report.unchanged++
      link.base = now
      link.pStatus = a.status
      delete link.needsBaseline
      continue
    }
    if (!live) {
      report.updated++
      continue
    }
    try {
      if (changed(toP)) {
        const result = await p.update(a.id, toP)
        if (
          result.id !== a.id ||
          !validateIssue(result) ||
          Object.keys(toP).some((k) => (result[k] ?? '') !== toP[k])
        )
          throw Error('Issue write not confirmed')
        a = result
      }
      const expected = project(a)
      const patch = Object.fromEntries(
        fields.filter((k) => expected[k] !== b[k]).map((k) => [k, expected[k]]),
      )
      if (changed(patch)) b = await h.update(b.id, patch)
      if (
        b.id !== link.h ||
        b.tenant !== tenant ||
        !validateCard(b) ||
        fields.some((k) => expected[k] !== b[k])
      )
        throw Error('Card write not confirmed')
      link.base = snapshot(expected)
      link.pStatus = a.status
      delete link.needsBaseline
      report.updated++
    } catch {
      report.errors.push({ p: link.p, h: link.h, reason: 'update-not-confirmed' })
    }
  }
  // Cards already present before enabling writes never become new requests by accident.
  if (!writable) {
    for (const id of right.keys())
      if (!linkedH.has(id)) {
        state.ignored.push(id)
        linkedH.add(id)
      }
  }
  state.mode = mode
  await persist()
  async function create(a, b) {
    if (!live) {
      report.created++
      return true
    }
    state.pending = { p: a?.id ?? null, h: b?.id ?? null }
    await persist()
    try {
      const key = creationKey(state.pending)
      if (a) {
        b = await h.create(project(a), key)
        if (!b.id || b.tenant !== tenant || !validateCard(b) || linkedH.has(b.id) || right.has(b.id))
          throw Error('Unexpected card')
      } else {
        a = await p.create(
          {
            title: b.title,
            description: b.body ?? '',
            priority: priority(b.priority),
            status: inbound.get(b.status),
          },
          key,
        )
        if (
          !a.id ||
          !validateIssue(a) ||
          linkedP.has(a.id) ||
          left.has(a.id) ||
          (a.companyId && a.companyId !== companyId)
        )
          throw Error('Unexpected issue')
      }
    } catch {
      report.errors.push({ ...state.pending, reason: 'ambiguous-create' })
      return false
    }
    track(a.id, b.id)
    const expected = project(a)
    const link = { p: a.id, h: b.id, base: snapshot(b), pStatus: a.status }
    if (fields.some((k) => expected[k] !== b[k])) link.needsBaseline = true
    state.links.push(link)
    delete state.pending
    await persist()
    report.created++
    if (link.needsBaseline) {
      try {
        const out = await h.update(b.id, expected)
        if (out.id !== b.id || out.tenant !== tenant || fields.some((k) => expected[k] !== out[k]))
          throw Error('Not confirmed')
        link.base = snapshot(expected)
        delete link.needsBaseline
      } catch {
        report.errors.push({ p: a.id, h: b.id, reason: 'projection-incomplete' })
      }
      await persist()
    }
    return true
  }
  for (const a of left.values())
    if (!linkedP.has(a.id)) {
      if (!validateIssue(a)) {
        conflict(a.id, null, 'unsupported-issue')
        continue
      }
      if (!(await create(a, null))) return report
    }
  if (writable)
    for (const b of right.values())
      if (!linkedH.has(b.id)) {
        if (!validateCard(b) || b.body?.startsWith('Paperclip · ')) {
          conflict(null, b.id, 'unbound-or-unsafe')
          continue
        }
        if (!(await create(null, b))) return report
      }
  return report
}
