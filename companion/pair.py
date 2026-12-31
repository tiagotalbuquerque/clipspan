"""Opt-in, time-limited proof of an existing local Hermes profile. No proxy."""
import argparse
import asyncio
import fcntl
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
                 origin=args.dashboard, profile=profile, gateway=args.gateway)
    os.umask(0o077)
    root = Path(__file__).resolve().parents[1] / '.clipspan'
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

        app = web.Application(client_max_size=2048)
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
    asyncio.run(serve(parser.parse_args()))
