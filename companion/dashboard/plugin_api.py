"""Only the gated primary Hermes session can approve a Clipspan request."""
import html
import asyncio
import os
import sys
import hmac
import re
import secrets
from urllib.parse import parse_qs
import importlib.util
import json
from pathlib import Path
from fastapi import APIRouter, Request, HTTPException
from fastapi.responses import HTMLResponse
from hermes_constants import get_hermes_home

spec = importlib.util.spec_from_file_location('clipspan_consent', Path(__file__).with_name('consent.py'))
consent = importlib.util.module_from_spec(spec)
spec.loader.exec_module(consent)
provider_spec = importlib.util.spec_from_file_location('clipspan_provider', Path(__file__).with_name('provider.py'))
provider = importlib.util.module_from_spec(provider_spec)
provider_spec.loader.exec_module(provider)
router = APIRouter()
root = Path(get_hermes_home()) / 'clipspan'
csrf_key = secrets.token_bytes(32)


def proof(state, identity):
    return hmac.digest(csrf_key, (identity + ':' + state).encode(), 'sha256').hex()


def groups(scope, identity):
    company = scope['company']
    base = root / 'organizations' / company
    if not consent.authorized_owner(base,identity):
        return {}
    receipt = base / 'binding.json'
    home = base / '.hermes'
    available = consent.boards(home)
    if receipt.exists():
        binding = json.loads(receipt.read_text())
        if not consent.same_destination(binding['scope'], scope) or binding['identity'] != identity:
            return {}
        return {k:v for k,v in available.items() if k == binding['tenant']}
    slug = 'org-'+company
    folder = home/'kanban/boards'/slug
    if not folder.exists() and not folder.is_symlink():
        available[slug] = 'Criar quadro exclusivo'
    return available


def eligible(scope, identity):
    base = root / 'organizations' / scope['company']
    profiles = base / '.hermes' / 'profiles'
    if not consent.authorized_owner(base,identity):
        return []
    if not profiles.is_dir() or profiles.resolve() != profiles:
        return []
    receipt = base / 'binding.json'
    managed = None
    if receipt.exists():
        binding = json.loads(receipt.read_text())
        if not consent.same_destination(binding['scope'], scope) or binding['identity'] != identity:
            return []
        managed = binding['profile']
    return sorted(p.name for p in profiles.iterdir()
                  if re.fullmatch('[a-z][a-z0-9_-]{0,62}', p.name)
                  and p.name not in ('default', 'hermes', 'new')
                  and not p.is_symlink() and p.is_dir() and not p.stat().st_mode & 0o077
                  and not (root.parent/'profiles'/p.name).exists() and not (root.parent/'profiles'/p.name).is_symlink()
                  and (not (p/'auth.json').exists() or (managed == p.name and (p/'.clipspan-provider').is_file()))
                  and not (p/'auth.json').is_symlink()
                  and not (p/'.env').is_symlink() and not (p/'config.yaml').is_symlink()
                  and (p / 'SOUL.md').is_file() and not (p / 'SOUL.md').is_symlink()
                  and (p.name == managed if managed else not (p / '.env').exists()))
headers = {'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin',
           'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"}


def pending(request, state):
    session = getattr(request.state, 'session', None)
    if not session or not session.user_id or not session.provider or not getattr(request.app.state, 'auth_required', False):
        raise HTTPException(403)
    origins = json.loads((root / 'origins.json').read_text())
    db = consent.Ledger(root / 'consent.db')
    try:
        scope = db.inspect(state)
        consent.check(scope['origin'] == origins['board'])
        consent.check(request.headers.get('host') == origins['hermes'].split('://')[1])
        if request.method == 'POST':
            consent.check(request.headers.get('origin') == origins['hermes'])
    except PermissionError:
        raise HTTPException(403) from None
    return db, scope, consent.digest(json.dumps([session.provider, session.issuer, session.user_id]))


logins = {}


async def finish_login(child, home):
    try:
        await asyncio.wait_for(child.wait(),900)
    except (asyncio.TimeoutError, asyncio.CancelledError):
        if child.returncode is None:
            child.kill()
            await child.wait()
    finally:
        logins.pop(home,None)


@router.get('/provider/{name}')
@router.post('/provider/{name}')
async def authorize_provider(request: Request, name: str):
    session = getattr(request.state,'session',None)
    origins = json.loads((root/'origins.json').read_text())
    if not (session and session.user_id and session.provider and getattr(request.app.state,'auth_required',False)
            and request.headers.get('host') == origins['hermes'].split('://')[1]
            and re.fullmatch('[a-z][a-z0-9_-]{0,62}',name)):
        raise HTTPException(403)
    identity = consent.digest(json.dumps([session.provider,session.issuer,session.user_id]))
    try:
        home, _, stamp = provider.destination(root,name,identity)
    except (PermissionError,ValueError,KeyError,OSError):
        raise HTTPException(403) from None
    csrf = proof('provider:'+stamp,identity)
    if request.method == 'GET':
        return HTMLResponse(f'<meta charset=utf-8><h1>Autorizar OpenAI Codex no Hermes</h1>'
            f'<p>Empresa {home.parents[2].name} · perfil {name}. Esta ação seleciona {provider.MODEL} neste perfil. '
            'Use apenas uma conta autorizada. A execução posterior do CEO pode consumir sua cota. '
            'O login não envia tarefas nem inicia a migração.</p>'
            f'<form method=post><button name=allow value="{csrf}">Entrar no provedor</button></form>'
            '<p>Para recusar, feche esta janela.</p>',headers=headers)
    if (request.headers.get('origin') != origins['hermes'] or home in logins or
            not hmac.compare_digest(await request.body(),('allow='+csrf).encode())):
        raise HTTPException(403)
    base = home.parents[2]
    env = {k:os.environ[k] for k in ('PATH','UV_CACHE_DIR','HERMES_RUNTIME_DIR','PYTHONPATH') if k in os.environ}
    env.update(HOME=str(base),HERMES_HOME=str(home),TMPDIR=str(base))
    logins[home] = None
    child = None
    try:
        child = await asyncio.create_subprocess_exec(sys.executable,'-Bu',str(Path(__file__).with_name('provider.py')),
            identity,stamp,env=env,cwd=base,stdin=asyncio.subprocess.DEVNULL,stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL)
        code = (await asyncio.wait_for(child.stdout.readline(),25)).strip().decode('ascii')
        consent.check(re.fullmatch('[A-Z0-9-]{6,20}',code))
        logins[home] = asyncio.create_task(finish_login(child,home))
    except BaseException:
        logins.pop(home,None)
        if child and child.returncode is None:
            child.kill()
            await child.wait()
        raise HTTPException(503) from None
    return HTMLResponse('<meta charset=utf-8><h1>Confirme no provedor</h1>'
        f'<p>Use <strong>{code}</strong> somente em <a rel="noreferrer" target="_blank" '
        'href="https://auth.openai.com/codex/device">auth.openai.com/codex/device</a>. '
        'Não compartilhe o código. Após aprovar, volte ao Clipspan e clique em Reconectar. '
        'Se não deseja autorizar, não confirme no provedor.</p>',headers=headers)


@router.get('/consent/{state}')
async def show(request: Request, state: str):
    db, scope, identity = pending(request, state)
    fields = ''.join(f'<dt>{label}</dt><dd>{html.escape(scope[key])}</dd>' for key, label in [
        ('origin', 'Painel'), ('operator', 'Operador'), ('company', 'Empresa'), ('target', 'CEO'),
        ('digest', 'Resumo SHA-256 de AGENTS.md')])
    options = ''.join(f'<option>{name}</option>' for name in eligible(scope, identity))
    tenants = groups(scope, identity)
    group_options = ''.join(f'<option value="{html.escape(key)}">{html.escape(label)} · {html.escape(key)}</option>'
                            for key,label in tenants.items())
    if tenants and not (root/'organizations'/scope['company']/'binding.json').exists():
        group_options = '<option value="">Escolha o grupo a reservar</option>' + group_options
        options += '<option value=new>Criar perfil isolado</option>'
    model = json.loads((root / 'origins.json').read_text()).get('model')
    notice = ('Modelo local: ' + html.escape(model['default']) + '. Ao criar, o Hermes configura este modelo. '
              'Autoriza testar a resposta com uma frase fixa, sem enviar cartões.' if model else
              'Após parear, autorize o provedor separadamente no Hermes. Sem provedor não há migração.')
    return HTMLResponse('<meta charset=utf-8><title>Clipspan</title><h1>Conectar ao Hermes</h1>'
                        f'<dl>{fields}</dl><p>Cartões desligados. A migração exige revisão separada.</p>'
                        '<form method=post><button name=decision value=deny>Negar</button></form>'
                        '<form method=post>'
                        f'<input type=hidden name=csrf value="{proof(state, identity)}">'
                        f'<label>Grupo exclusivo <select name=tenant required>{group_options}</select></label>'
                        '<label>Perfil <select name=profile required><option value="">Selecione</option>'
                        f'{options}</select></label>'
                        '<label>Nome se novo <input name=name maxlength=63></label>'
                        f'<p>{notice}</p><p>Autoriza preparar apenas a rota e o pareamento deste CEO por até uma hora (ou menos, conforme a política da instalação). '
                        'Não autoriza sincronização nem alteração das instruções.</p>'
                        '<button name=decision value=allow>Autorizar pareamento</button></form>', headers=headers)


@router.post('/consent/{state}')
async def decide(request: Request, state: str):
    db, scope, identity = pending(request, state)
    raw = await request.body()
    path = db.return_path(state)
    if raw == b'decision=deny':
        db.cancel(state, scope)
        return finish(scope, state, None, path)
    if len(raw) > 1024 or request.headers.get('content-type') != 'application/x-www-form-urlencoded':
        raise HTTPException(400)
    try:
        params = parse_qs(raw.decode('ascii'), keep_blank_values=True, strict_parsing=True, max_num_fields=5)
        consent.check(all(len(values) == 1 for values in params.values()))
        form = {key: values[0] for key, values in params.items()}
        consent.check(form['decision'] == 'allow' and hmac.compare_digest(form['csrf'], proof(state, identity)))
        consent.check(form['tenant'] in groups(scope, identity))
        create = form['profile'] == 'new'
        name = form['name'] if create else form['profile']
        consent.check(re.fullmatch('[a-z][a-z0-9_-]{0,62}', name) and name != 'new')
        target = root.parent / 'profiles' / name
        base = root / 'organizations' / scope['company']
        local = base / '.hermes' / 'profiles' / name
        if create:
            consent.check(not target.is_symlink() and not target.exists() and not local.exists()
                          and not local.is_symlink() and not (base / 'binding.json').exists())
        else:
            consent.check(name in eligible(scope, identity))
        code = db.decide(state, identity, form['tenant'], name, create)
    except (PermissionError, KeyError, ValueError, TypeError):
        raise HTTPException(403) from None
    return finish(scope, state, code, path)


def finish(scope, state, code, path):
    nonce = secrets.token_hex(16)
    policy = dict(headers)
    policy['Content-Security-Policy'] += f"; script-src 'nonce-{nonce}'"
    payload = json.dumps(dict(type='clipspan', state=state, code=code))
    origin = json.dumps(scope['origin'])
    message = 'Consentimento registrado.' if code else 'Conexão recusada.'
    if path:
        policy['Referrer-Policy'] = 'no-referrer'
        target = scope['origin'] + path + '#clipspan=' + state + '.' + (code or 'denied')
        return HTMLResponse(f'<meta charset=utf-8>{message}'
                            f'<script nonce="{nonce}">location.replace({json.dumps(target)})</script>',
                            headers=policy)
    return HTMLResponse(f'<meta charset=utf-8>{message} Volte ao painel para conferir o resultado.'
                        f'<script nonce="{nonce}">if(window.opener){{window.opener.postMessage({payload}, {origin});window.close()}}</script>',
                        headers=policy)
