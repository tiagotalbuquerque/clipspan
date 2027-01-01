"""Opt-in, time-limited proof of an existing local Hermes profile. No proxy."""
import argparse
import asyncio
import fcntl
import hashlib
import hmac
import json
import stat
import os
from pathlib import Path
import re
import secrets
import time
from uuid import UUID

from aiohttp import ClientError, ClientSession, ClientTimeout, web
from hermes_cli.profiles import profile_matches_home
from hermes_constants import get_hermes_home
from hermes_state import SessionDB


async def provider_ready():
    try:
        expected = json.loads(os.environ['CLIPSPAN_LOCAL_MODEL'])
        if expected is None:
            from dashboard.provider import ready
            return ready(Path(get_hermes_home()))
        if not expected or not re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{3,4}/v1',expected['base_url']):
            return False
        from hermes_cli.config import load_config_readonly
        from hermes_cli.runtime_provider import resolve_runtime_provider
        model = load_config_readonly()['model']
        if any(model.get(k) != v for k,v in expected.items()):
            return False
        resolved = resolve_runtime_provider(requested=model['provider'],target_model=model['default'])
        if resolved.get('base_url','').rstrip('/') != expected['base_url']:
            return False
        # Separate client: never forward the gateway bearer to inference.
        async with ClientSession(timeout=ClientTimeout(total=3),trust_env=False) as probe:
            payload = dict(model=model['default'],max_tokens=4,temperature=0,stream=False,
                           messages=[dict(role='user',content='Hello')])
            async with probe.post(expected['base_url']+'/chat/completions',json=payload,allow_redirects=False) as r:
                if r.status != 200:
                    return False
                result = await r.json()
                text = result['choices'][0]['message']['content']
                return result['model'] == model['default'] and isinstance(text,str) and bool(text.strip())
    except Exception:
        return False


async def serve(args):
    match = re.fullmatch(r'http://127\.0\.0\.1:([0-9]{1,5})/p/([a-z][a-z0-9_-]{0,62})', args.gateway)
    if not match or not 0 < int(match[1]) < 65536 or match[2] in ('default', 'hermes'):
        raise ValueError('Use a rota local exata do perfil não padrão.')
    profile = match[2]
    if not profile_matches_home(profile) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,62}', args.group):
        raise ValueError('Perfil ou grupo incorreto.')
    key = os.environ.get('API_SERVER_KEY', '')
    if len(key) < 16:
        raise ValueError('O processo local precisa da credencial do próprio gateway.')
    company = str(UUID(args.company))
    scope = dict(companyId=company, tenant=args.group, target=str(UUID(args.agent)),
                 origin=args.dashboard, profile=profile,
                 gateway=(f'http://127.0.0.1:18642/p/{profile}' if args.transport and os.getenv('CLIPSPAN_PROOF_KEY') else args.gateway))
    proof_key = os.environ.get('CLIPSPAN_PROOF_KEY', key) if args.transport else key
    os.umask(0o077)
    root = Path(__file__).resolve().parents[1] / '.clipspan'
    if args.transport:
        root = Path(args.transport)
        if root.name != '.clipspan' or root.resolve() != root or not root.is_dir():
            raise PermissionError('Transporte privado indisponível.')
    else:
        root.mkdir(mode=0o700, exist_ok=True)
    if root.is_symlink() or root.stat().st_uid != os.getuid() or root.stat().st_mode & 0o077:
        raise PermissionError('Diretório de pareamento inseguro.')
    # Keep both locks until exit. No concurrent lease on a company or a profile.
    locks = []
    for path in (root / (company + '.lock'), Path(get_hermes_home()) / '.clipspan.lock'):
        lock = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        locks.append(lock)
    socket = root / company
    if socket.is_socket():
        socket.unlink()
    lease = secrets.token_hex(32)
    marker = 'clipspan_' + secrets.token_hex(16)
    title = 'Clipspan ' + secrets.token_hex(16)
    deadline = time.monotonic() + 3600
    async with ClientSession(timeout=ClientTimeout(total=15), trust_env=False,
                             headers={'Authorization': 'Bearer ' + key}) as client:
        async def proof():
            async with client.get(args.gateway + '/api/sessions/' + marker, allow_redirects=False) as r:
                if r.status != 200:
                    return False
                data = await r.json()
                row = data.get('session', {})
                return (data.get('object') == 'hermes.session' and row.get('id') == marker
                        and row.get('title') == title and row.get('message_count') == 0)

        async def check(request):
            body = await request.json()
            try:
                valid = body == scope and time.monotonic() < deadline and await proof()
            except (ConnectionError, asyncio.TimeoutError, ValueError, ClientError):
                valid = False
            if not valid or time.monotonic() >= deadline:
                raise web.HTTPForbidden()
            return web.json_response({'lease': lease})

        app = web.Application(client_max_size=128000)
        if args.transport and 'CLIPSPAN_PROOF_KEY' in os.environ:
            async def provider(request):
                await check(request)
                return web.json_response(dict(lease=lease,ready=await provider_ready(),
                    login=json.loads(os.environ['CLIPSPAN_LOCAL_MODEL']) is None))
            app.router.add_post('/provider',provider)
        if args.switch_user:
            if not re.fullmatch('[0-9a-f]{64}', args.agents_sha256 or ''):
                raise ValueError('Confira o SHA256 de AGENTS.md.')
            path = Path(get_hermes_home()) / 'SOUL.md'
            def read(file):
                with os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
                    info = os.fstat(f.fileno())
                    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid()
                            or info.st_nlink != 1 or info.st_mode & 0o022 or info.st_size > 18000):
                        raise web.HTTPConflict()
                    return f.read().decode('utf8')

            def create(file, text):
                with file.open('xb') as f:
                    f.write(text.encode())
                    f.flush()
                    os.fsync(f.fileno())

            def replace(expected, desired):
                # Never overwrite a racing writer. Keep displaced files for reconciliation.
                if read(path) != expected:
                    raise web.HTTPConflict()
                temp = path.parent / ('.clipspan-' + secrets.token_hex(16))
                moved = temp.with_suffix('.displaced')
                create(temp, desired)
                os.rename(path, moved)
                try:
                    if read(moved) != expected:
                        raise web.HTTPConflict()
                    os.link(temp, path)
                    temp.unlink()
                except Exception:
                    if not path.exists():
                        os.link(moved, path)
                        moved.unlink()
                    raise
                if read(path) != desired or read(moved) != expected:
                    raise web.HTTPConflict()
                moved.unlink()

            lock = asyncio.Lock()
            journal = path.parent / '.clipspan-switch.json'
            current = tuple(json.loads(read(journal))) if journal.exists() else None
            def record(value):
                nonlocal current
                if value is None:
                    journal.unlink()
                else:
                    temp = path.parent / ('.clipspan-' + secrets.token_hex(16))
                    create(temp,json.dumps(value))
                    os.replace(temp,journal)
                current = value
            async def switch(request):
                nonlocal current
                body = await request.json()
                async with lock:
                    if (body['scope'] != scope or body['user'] != args.switch_user
                            or body['digest'] != args.agents_sha256 or not await proof()
                            or time.monotonic() >= deadline):
                        raise web.HTTPForbidden()
                    op = body['op']
                    if (op == 'reserve' and args.transport and 'CLIPSPAN_PROOF_KEY' in os.environ
                            and not await provider_ready()):
                        raise web.HTTPConflict()
                    ticket = str(UUID(body['ticket']))
                    revision = hashlib.sha256(body.get('next','').encode()).hexdigest()
                    backup = path.parent / ('.clipspan-' + ticket + '.bak')
                    if op in ('restore', 'apply', 'verify') and read(backup) != body['before']:
                        raise web.HTTPConflict()
                    if op == 'reserve' and current is None and read(path) == body['before']:
                        create(backup, body['before'])
                        record((ticket, revision, 'pending'))
                    elif op == 'apply' and current == (ticket, revision, 'pending'):
                        replace(body['before'], body['next'])
                        record((ticket, revision, 'applied'))
                    elif op == 'restore' and current and current[:2] == (ticket, revision):
                        if read(path) == body['next']:
                            replace(body['next'], body['before'])
                        if read(path) != read(backup):
                            raise web.HTTPConflict()
                        record(None)
                    elif op == 'verify' and current and current[:2] == (ticket, revision):
                        if read(path) not in (body['before'], body['next']):
                            raise web.HTTPConflict()
                    elif op != 'inspect':
                        raise web.HTTPConflict()
                    return web.json_response(dict(lease=lease, soul=read(path),
                        proof=hmac.new(proof_key.encode(), body['nonce'].encode(), hashlib.sha256).hexdigest()))
            app.router.add_post('/switch', switch)
            if args.transport and 'CLIPSPAN_PROOF_KEY' in os.environ:
                async def cards(request):
                    from cards import access
                    from dashboard.consent import Ledger
                    body = await request.json()
                    home = Path(get_hermes_home())
                    async with lock:
                        if (body.get('scope') != scope or not current or current[2]!='applied' or
                                current[0]!=body.get('ticket') or hashlib.sha256(read(path).encode()).hexdigest()!=current[1]
                                or not await proof() or time.monotonic()>=deadline):
                            raise web.HTTPForbidden()
                        try:
                            grant = dict(company=company,operator=args.switch_user,target=scope['target'],
                                         origin=os.environ['CLIPSPAN_BOARD_ORIGIN'],digest=args.agents_sha256)
                            choice = Ledger(home.parents[4]/'consent.db').resolve(body['handle'],grant)
                            if choice['tenant']!=args.group or choice['profile']!=profile:
                                raise PermissionError()
                            result = access(home.parents[1],args.group,body['op'],body['args'])
                            return web.json_response(dict(lease=lease,result=result))
                        except Exception:
                            raise web.HTTPForbidden() from None
                app.router.add_post('/cards',cards)
        app.router.add_post('/check', check)
        runner = web.AppRunner(app, access_log=None)
        with SessionDB() as db:
            db.create_session(marker, source='api_server')
            try:
                db.set_session_title(marker, title)
                if not await proof():
                    raise RuntimeError('O gateway não encontrou a sessão no perfil local.')
                await runner.setup()
                await web.UnixSite(runner, str(socket)).start()
                print('READY paired', flush=True)
                stop = asyncio.Event()
                for signum in (2, 15):
                    asyncio.get_running_loop().add_signal_handler(signum, stop.set)
                try:
                    await asyncio.wait_for(stop.wait(), timeout=max(0, deadline - time.monotonic()))
                except asyncio.TimeoutError:
                    pass
            finally:
                await runner.cleanup()
                row = db.get_session(marker)
                if row and row.get('title') == title and row.get('message_count') == 0:
                    db.delete_session(marker)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Permitir a prova de uma sessão vazia por até uma hora. Ctrl+C revoga.')
    for field in ('company', 'group', 'agent', 'dashboard', 'gateway'):
        parser.add_argument(field)
    parser.add_argument('--approve', action='store_true', required=True,
                        help='Autorizar a sessão vazia e temporária no perfil atual')
    parser.add_argument('--switch-user')
    parser.add_argument('--transport')
    parser.add_argument('--agents-sha256')
    asyncio.run(serve(parser.parse_args()))
