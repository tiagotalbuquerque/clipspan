const writable = new Set(['title', 'description', 'status', 'priority'])

function fields(input) {
  if (!input || !Object.keys(input).length || Object.keys(input).some((k) => !writable.has(k))) {
    throw new Error('Invalid issue fields')
  }
  return { ...input }
}

function ordinary(row) {
  return (
    !row.hiddenAt &&
    !row.archivedAt &&
    !row.hidden &&
    !row.archived &&
    !row.conversationAgentId &&
    !row.conversationUserId &&
    !row.isChat &&
    !/chat|conversation/i.test(row.originKind ?? '') &&
    !row.externalChannelBinding &&
    !row.conversationState &&
    row.visibility !== 'private' &&
    (row.scope === 'board' || (row.scope === 'agent' && row.originKind === 'plugin:clipspan')) &&
    (!row.surfaceVisibility || row.surfaceVisibility === 'default')
  )
}

export function paperclip(ctx, { companyId, mode, dryRun }) {
  const { issues } = ctx
  function record(row) {
    if (!row?.id || row.companyId !== companyId) throw new Error('Issue scope mismatch')
    if (!ordinary(row)) return null
    const { id, identifier, projectId, title, description, status, priority, assigneeAgentId } = row
    return {
      id,
      identifier,
      projectId,
      title,
      description,
      status,
      priority,
      assigneeAgentId,
      originId: row.originKind === 'plugin:clipspan' ? row.originId : null,
    }
  }
  function guard() {
    if (mode !== 'bidirectional' || dryRun !== false) throw new Error('Paperclip writes disabled')
  }
  function checked(row) {
    const result = record(row)
    if (!result) throw new Error('Issue outside sync scope')
    return result
  }
  return {
    async list() {
      const seen = new Set(),
        result = []
      for (;;) {
        const page = await issues.list({ companyId, limit: 100, offset: seen.size })
        if (!Array.isArray(page) || page.length > 100) throw new Error('Invalid issue page')
        if (!page.length) return result
        for (const row of page) {
          const issue = record(row)
          if (seen.has(row.id) || seen.size >= 50000) throw new Error('Incomplete issue listing')
          seen.add(row.id)
          if (issue) result.push(issue)
        }
      }
    },
    async create(input, key) {
      guard()
      return checked(await issues.create({ ...fields(input), companyId, scope: 'board', originId: key }))
    },
    async update(id, patch) {
      guard()
      const current = checked(await issues.get(id, companyId))
      if (current.id !== id) throw new Error('Issue mismatch')
      return checked(await issues.update(id, fields(patch), companyId))
    },
  }
}
