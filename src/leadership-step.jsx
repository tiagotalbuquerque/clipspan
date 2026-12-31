import React from 'react'

// Remount when the saved route changes. No requests during render or on mount.
export function LeadershipStep({
  companyId,
  plugin,
  api,
  saveApproval,
  onVerified,
  disabled = false,
}) {
  const [data, set] = React.useState({})
  const [mode, choose] = React.useState('')
  const [name, edit] = React.useState('')
  const [pending, wait] = React.useState(false)
  const [error, report] = React.useState('')
  const [accepted, accept] = React.useState(false)
  const active = React.useRef(true)
  React.useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  function reset() {
    accept(false)
    set({})
    choose('')
    edit('')
    report('')
    onVerified?.(false)
  }
  async function run(op) {
    if (pending || disabled) return
    wait(true)
    report('')
    onVerified?.(false)
    let savingApproval = false
    try {
      if (op === 'confirm' && data.approval) {
        if (!accepted || !saveApproval) throw Error()
        savingApproval = true
        await saveApproval(data.approval)
        savingApproval = false
        if (!active.current) return
      }
      const { data: r } = await api(`plugins/${encodeURIComponent(plugin)}/bridge/action`, {
        key: 'leadership',
        companyId,
        params: {
          companyId,
          op,
          profile: name,
          ticket: data.ticket,
          confirm: op === 'create' || (op === 'confirm' && accepted),
        },
      })
      if (!active.current) return
      if (r?.error) {
        report(r.error)
        if (op === 'confirm') set({})
        return
      }
      if (op === 'cancel' && r?.cancelled) return reset()
      if (['inspect', 'existing', 'new'].includes(op) && r?.source) {
        choose(op === 'inspect' ? '' : op)
        edit(r.profiles?.length === 1 ? r.profiles[0] : '')
        set(r)
      } else if (op === 'create' && r?.created === name) {
        choose('existing')
        set({ ...data, profiles: [name], created: name })
      } else if (op === 'preview' && r?.ticket) {
        set(r)
        accept(false)
      } else if (op === 'confirm' && r?.verified === true) {
        set(r)
        onVerified?.(true)
      } else throw Error()
    } catch (err) {
      if (active.current) {
        reset()
        if (savingApproval && err.message === '403') {
          report('Somente um administrador da instância pode salvar a aprovação. Peça que abra o Clipspan nesta organização e revise o vínculo.')
          return
        }
        report(
          op === 'create'
            ? 'Criação não confirmada. Não repita a operação. Confira no Hermes e, se o perfil existir, escolha “Usar perfil existente”.'
            : 'Não foi possível confirmar o resultado. Confira o Paperclip e o Hermes antes de repetir.',
        )
      }
    } finally {
      if (active.current) wait(false)
    }
  }
  return (
    <fieldset disabled={disabled || pending} style={{ marginTop: 18, padding: 16, minWidth: 0 }}>
      <legend>4. Confirmar a liderança no Hermes</legend>
      {disabled ? (
        <p>Conecte o Hermes e salve o grupo antes de continuar.</p>
      ) : data.verified ? (
        <p role="status">Liderança verificada. Agora você pode ativar os cartões.</p>
      ) : !data.source ? (
        <>
          <p>
            A mudança precisa de aprovação no Paperclip. Entrar no Hermes não transfere a liderança.
          </p>
          <button type="button" onClick={() => run('inspect')}>
            Identificar liderança atual
          </button>
        </>
      ) : data.ticket ? (
        <>
          <p>
            {data.kind === 'linked'
              ? 'Validar o vínculo existente'
              : data.kind === 'switch'
                ? 'Manter o mesmo agente e trocar o adaptador'
                : 'Transferir para o sucessor aprovado'}{' '}
            · {name}
          </p>
          <p>
            Confira o perfil escolhido. Esta revisão vale por cinco minutos.
            {data.kind === 'linked' &&
              ' O vínculo atual será testado sem copiar instruções nem alterar cargos.'}
          </p>
          {data.preview && (
            <>
              <p>
                AGENTS.md será incorporado ao bloco gerenciado de SOUL.md. A política local será
                mantida. Antes de confirmar, peça ao administrador que aprove esta revisão
                específica no serviço do conselho.
              </p>
              <pre
                style={{
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                  maxHeight: 230,
                  overflow: 'auto',
                }}
              >
                {data.preview}
              </pre>
            </>
          )}
          <p>
            Rota do perfil e elegibilidade para receber tarefas verificadas. Nenhuma tarefa foi
            enviada.
          </p>
          <label>
            <input type="checkbox" checked={accepted} onChange={(e) => accept(e.target.checked)} />{' '}
            Revisei e autorizo esta operação nesta empresa.
          </label>{' '}
          <button type="button" disabled={!accepted} onClick={() => run('confirm')}>
            {data.kind === 'linked' ? 'Confirmar vínculo' : 'Confirmar transição'}
          </button>
        </>
      ) : (
        <>
          <p>
            Liderança identificada no Paperclip. Use apenas um perfil autorizado para esta
            organização.
          </p>
          {!mode ? (
            <>
              <button type="button" onClick={() => run('existing')}>
                Usar perfil existente
              </button>
              <button type="button" onClick={() => run('new')}>
                Criar novo perfil
              </button>
            </>
          ) : data.profiles ? (
            data.profiles.length === 0 ? (
              <p>Nenhum perfil autorizado neste grupo.</p>
            ) : (
              <label>
                Perfil autorizado{' '}
                <select value={name} onChange={(e) => edit(e.target.value)}>
                  <option value="" disabled>
                    Selecione
                  </option>
                  {data.profiles.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
            )
          ) : (
            <label>
              {mode === 'new' ? 'Nome do novo perfil' : 'Nome exato do perfil reservado'}{' '}
              <input
                value={name}
                maxLength={63}
                autoComplete="off"
                onChange={(e) => edit(e.target.value)}
              />
            </label>
          )}
          {data.created && (
            <p>Perfil criado. Configure o modelo e o gateway no Hermes antes de testar.</p>
          )}
          {mode && (
            <button
              type="button"
              disabled={
                !/^[a-z][a-z0-9_-]{0,62}$/.test(name) || ['default', 'hermes'].includes(name)
              }
              onClick={() => run(mode === 'new' ? 'create' : 'preview')}
            >
              {mode === 'new'
                ? 'Criar perfil isolado sem mudar a liderança'
                : 'Revisar e testar perfil'}
            </button>
          )}
        </>
      )}
      {data.source && (
        <button type="button" onClick={() => run('cancel')}>
          Cancelar
        </button>
      )}
      {pending && <p role="status">Verificando…</p>}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  )
}
