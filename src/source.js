// Paperclip copies these keys on type changes if omitted. Never inherit values.
export function clearInherited(settings) {
  return Object.fromEntries(['cwd', 'timeoutSec', 'graceSec', 'paperclipSkillSync']
    .filter(key => Object.hasOwn(settings, key)).map(key => [key, null]))
}
const bundle = ['instructionsFilePath', 'instructionsRootPath', 'instructionsEntryFile', 'instructionsBundleMode']
const codex = {
  model: 'string', cwd: 'string', modelReasoningEffort: 'string', sandbox: 'string',
  timeoutSec: 'number', graceSec: 'number', search: 'boolean', fastMode: 'boolean',
  dangerouslyBypassApprovalsAndSandbox: 'boolean', skipGitRepoCheck: 'boolean',
}
export function splitSource(type, config) {
  const paths = {}, settings = {}
  const fields = type === 'codex_local' ? codex : type === 'process' ? { command: 'string' } : null
  function refuse() { throw Error('Configuração de origem incompatível com a reversão.') }
  if (!fields || config?.instructionsBundleMode !== 'managed' ||
      config.instructionsEntryFile !== 'AGENTS.md' || (type === 'process' && !config.command)) refuse()
  for (const [key, value] of Object.entries(config)) {
    if (type === 'codex_local' && key === 'paperclipSkillSync') {
      // Local selections belong to Codex. Snapshot only the reversible JSON shape.
      if (!value || !Object.hasOwn(value, 'desiredSkills') || Object.keys(value).length !== 1 ||
          !Array.isArray(value.desiredSkills)) refuse()
      const desiredSkills = [...value.desiredSkills]
      for (const skill of desiredSkills) {
        if (typeof skill !== 'string' || skill.length > 255 || /redacted/i.test(skill)) refuse()
        const parts = skill.split('/')
        if (parts.length === 1) {
          if (!/^[a-z0-9][a-z0-9_.:-]*$/i.test(skill)) refuse()
        } else if (parts.length !== 3 || !parts.every(part => /^[a-z0-9][a-z0-9_.-]*$/i.test(part))) refuse()
      }
      settings.paperclipSkillSync = { desiredSkills }
      continue
    }
    const path = bundle.includes(key)
    if (!path && !Object.hasOwn(fields, key)) refuse()
    if (typeof value !== (path ? 'string' : fields[key]) ||
        (typeof value === 'string' && /redacted|\*{3}|•{3}/i.test(value)) ||
        (typeof value === 'number' && !Number.isFinite(value))) refuse()
    if (path) paths[key] = value
    else settings[key] = value
  }
  return { paths, settings }
}