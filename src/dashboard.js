// Only navigate on explicit user action. Never probe the supplied host from Paperclip.
export function dashboardAddress(raw) {
  const invalid = { error: 'Use apenas o endereço do painel, sem usuário, senha, chave, parâmetros ou /api.' }
  if (!raw) return { error: '' }
  if (!/^https?:\/\/[^/]/i.test(raw) || /[\s\\@?#%]/.test(raw)) return invalid
  try {
    const url = new URL(raw)
    if (/\/(api|auth|login)(\/|$)/i.test(url.pathname) || /\/\./.test(raw)) return invalid
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (!local && url.protocol !== 'https:')
      return { error: 'Peça o endereço HTTPS do painel. HTTP só funciona no próprio computador, mesmo em rede privada.' }
    return { href: url.href, origin: url.origin, local }
  } catch {
    return invalid
  }
}
