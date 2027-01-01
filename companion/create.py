"""One-shot authorization for a blank profile in a disposable Hermes home."""
import argparse
import asyncio
import fcntl
import os
from pathlib import Path
import re
import secrets
import stat
import time
from uuid import UUID
from aiohttp import web


def owned(directory, private=False):
    info = directory.lstat()
    if (not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid()
            or info.st_mode & (0o077 if private else 0o022)):
        raise PermissionError('Diretório inseguro')


async def serve(args):
    os.umask(0o077)
    route = re.fullmatch(r'http://127\.0\.0\.1:([1-9][0-9]{0,4})/p/([a-z][a-z0-9_-]{0,62})', args.gateway)
    if (not route or int(route[1]) > 65535 or route[2] in ('default', 'hermes')
            or not re.fullmatch('[0-9a-f]{64}', args.digest)):
        raise ValueError('Destino ou hash inválido')
    name = route[2]
    company = str(UUID(args.company))
    scope = dict(companyId=company, target=str(UUID(args.agent)), tenant=args.group,
                 profile=name, origin=args.origin, gateway=args.gateway)
    expected = dict(scope=scope, user=args.user, digest=args.digest)
    home = Path(os.environ['HERMES_HOME'])
    if home != Path.home() / '.hermes' or home.resolve() != home:
        raise PermissionError('Use HOME descartável e HERMES_HOME=$HOME/.hermes')
    profiles = home / 'profiles'
    root = Path(__file__).resolve().parents[1] / '.clipspan'
    owned(root, True)
    lock = os.open(root / (company + '.lock'), os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    socket = root / company
    if socket.is_socket():
        socket.unlink()
    expires = time.monotonic() + 300
    consumed = asyncio.Event()

    async def create(request):
        body = await request.json()
        if body != expected or consumed.is_set() or time.monotonic() >= expires:
            raise web.HTTPForbidden()
        consumed.set()
        owned(home)
        owned(profiles)
        target = profiles / name
        try:
            target.mkdir(mode=0o700)
        except FileExistsError:
            raise web.HTTPConflict() from None
        # Never reuse, clone or recursively delete a directory, even on partial failure.
        for filename, text in [('config.yaml', '{}\n'), ('SOUL.md', '# Perfil isolado\n')]:
            with (target / filename).open('xb') as out:
                out.write(text.encode())
                out.flush()
                os.fsync(out.fileno())
        return web.json_response(dict(created=name, lease=secrets.token_hex(32)))

    app = web.Application(client_max_size=4096)
    app.router.add_post('/create', create)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    try:
        await web.UnixSite(runner, str(socket)).start()
        print('READY creation', flush=True)
        await asyncio.wait_for(consumed.wait(), timeout=300)
    finally:
        await runner.cleanup()
        os.close(lock)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ('company', 'group', 'agent', 'origin', 'gateway', 'user', 'digest'):
        parser.add_argument(field)
    parser.add_argument('--approve', action='store_true', required=True)
    asyncio.run(serve(parser.parse_args()))
