const writable = new Set(['title', 'body', 'priority', 'status'])
const statuses = new Set([
  'triage',
  'todo',
  'ready',
  'blocked',
  'scheduled',
  'review',
  'done',
  'archived',
])
const validId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)
const text = (value) => typeof value === 'string' && value.trim() !== ''

function validate(fields) {
  if (
    !fields ||
    Object.getPrototypeOf(fields) !== Object.prototype ||
    !Object.keys(fields).length ||
    Object.keys(fields).some((k) => !writable.has(k)) ||
    ('title' in fields && !text(fields.title)) ||
    ('body' in fields && typeof fields.body !== 'string') ||
    ('priority' in fields && !Number.isSafeInteger(fields.priority)) ||
    ('status' in fields && !statuses.has(fields.status))
  )
    throw new Error('Invalid Hermes task fields')
}

function record(task) {
  const { id, title, body, priority, status, assignee } = task ?? {}
  if (
    !validId(id) ||
    !text(title) ||
    !text(status) ||
    !Number.isSafeInteger(priority) ||
    !(body === null || typeof body === 'string') ||
    !(assignee === null || typeof assignee === 'string')
  ) {
    throw new Error('Invalid Hermes task response')
  }
  return { id, title, body: body ?? '', status, priority, assignee, tenant: task.tenant }
}

export function hermes({ baseUrl, board, token, tenant }) {
  if (
    board !== 'paperclip' ||
    !text(tenant) ||
    tenant.trim() !== tenant ||
    !text(token) ||
    /\s/.test(token)
  ) {
    throw new Error('Hermes requires board paperclip, a tenant and a token')
  }
  let url
  try {
    url = new URL(baseUrl)
  } catch {
    throw new Error('Invalid Hermes URL')
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !(url.protocol === 'https:' || (local && url.protocol === 'http:'))
  )
    throw new Error('Unsafe Hermes URL')
  const root = url.origin + url.pathname.replace(/\/+$/, '') + '/api/plugins/kanban'

  async function request(path, method = 'GET', data) {
    let response
    try {
      response = await fetch(root + path, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(30000),
        headers: {
          Authorization: `Bearer ${token}`,
          ...(data && { 'Content-Type': 'application/json' }),
        },
        body: data && JSON.stringify(data),
      })
    } catch {
      throw new Error('Hermes request failed')
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new Error(`Hermes HTTP ${response.status}`)
    }
    try {
      return await response.json()
    } catch {
      throw new Error('Invalid Hermes JSON')
    }
  }

  async function exists() {
    const result = await request('/boards?include_archived=true')
    if (!Array.isArray(result?.boards) || result.boards.some((b) => !text(b?.slug)))
      throw new Error('Invalid Hermes boards')
    const found = result.boards.find((b) => b.slug === board)
    if (found?.archived) throw new Error('Hermes board archived')
    return Boolean(found)
  }
  async function ensureBoard() {
    if (await exists()) return
    try {
      await request('/boards', 'POST', { slug: board, name: 'Paperclip', switch: false })
    } catch (error) {
      if (error.message !== 'Hermes HTTP 409') throw error
    }
    if (!(await exists())) throw new Error('Hermes board missing')
  }
  async function list() {
    const result = await request(
      '/board?' + new URLSearchParams({ board, tenant, include_archived: 'true' }),
    )
    if (
      !Array.isArray(result?.columns) ||
      result.cards === 'compact' ||
      result.columns.some((c) => !Array.isArray(c?.tasks))
    ) {
      throw new Error('Invalid Hermes snapshot')
    }
    return result.columns
      .flatMap((c) => c.tasks)
      .filter((t) => t.tenant === tenant)
      .map(record)
  }
  function owned(result, id) {
    const task = result?.task
    if (
      task?.tenant !== tenant ||
      (id && task.id !== id) ||
      task.assignee ||
      task.status === 'running'
    ) {
      throw new Error('Hermes task outside safe sync scope')
    }
    return record(task)
  }
  async function update(id, patch) {
    validate(patch)
    if (!validId(id)) throw new Error('Invalid Hermes task ID')
    const path = `/tasks/${id}?board=${board}`
    const payload =
      patch.status === 'done' ? { ...patch, summary: 'Marked done in Paperclip' } : { ...patch }
    const before = owned(await request(path), id)
    if (
      ['done', 'blocked', 'review'].includes(patch.status) &&
      ['triage', 'todo'].includes(before.status)
    ) {
      const open = owned(await request(path, 'PATCH', { status: 'ready' }), id)
      if (open.status !== 'ready') throw Error('Card cannot transition')
    }
    if (before.status === patch.status) {
      delete payload.status
      delete payload.summary
    }
    if (!Object.keys(payload).length) return before
    return owned(await request(path, 'PATCH', payload), id)
  }
  async function create(fields, key) {
    validate(fields)
    const { title, body, priority, status } = fields
    if (!text(title) || (key != null && !text(key))) throw new Error('Invalid Hermes create')
    const task = owned(
      await request(`/tasks?board=${board}`, 'POST', {
        title,
        body,
        priority,
        tenant,
        workspace_kind: 'scratch',
        triage: true,
        idempotency_key: key ?? undefined,
      }),
    )
    return status && task.status !== status ? update(task.id, { status }) : task
  }
  async function tenants() {
    const { boards } = await request('/boards?include_archived=true')
    if (!Array.isArray(boards)) throw Error('Invalid boards')
    const names = new Set()
    for (const slug of ['default', 'paperclip']) {
      if (!boards.some((b) => b.slug === slug && !b.archived)) continue
      // Hermes computes distinct tenant labels independently of the card filter.
      const page = await request(
        '/board?' +
          new URLSearchParams({ board: slug, tenant: '__clipspan_names_only__', cards: 'compact' }),
      )
      if (!Array.isArray(page.tenants)) throw Error('Missing tenant labels')
      for (const name of page.tenants)
        if (typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(name))
          names.add(name)
    }
    return [...names].sort((a, b) => a.localeCompare(b, 'pt-BR'))
  }
  return { ensureBoard, exists, list, create, update, tenants }
}
