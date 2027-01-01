"""Manage isolated organization roots. Never launch a second gateway in the operator's root."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import signal
import socket
import sys
import time
from aiohttp import ClientSession, ClientTimeout, ClientError
from dashboard.consent import authorized_owner, boards, check, same_destination
from dashboard import provider

here = Path(__file__).resolve().parent


async def spawn(env, *args, stdin=None, output=False):
    proc = await asyncio.create_subprocess_exec(
        sys.executable, '-u', *map(str, args), env=env, cwd=env['HOME'], start_new_session=True,
        stdin=asyncio.subprocess.PIPE if stdin else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE if output else asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.DEVNULL)
    if stdin:
        proc.stdin.write(stdin.encode())
        await proc.stdin.drain()
        proc.stdin.close()
    return proc


async def stop(proc):
    if proc is None or proc.returncode is not None:
        return
    try:
        os.killpg(proc.pid, signal.SIGTERM)
        await asyncio.wait_for(proc.wait(), 15)
    except asyncio.TimeoutError:
        os.killpg(proc.pid, signal.SIGKILL)
        await proc.wait()
    except ProcessLookupError:
        pass


def private_file(path):
    check(path.resolve() == path and path.is_file() and path.stat().st_nlink == 1
          and path.stat().st_uid == os.getuid() and not path.stat().st_mode & 0o077)
    return path.read_text()


def owns_env(path, key):
    lines = [s.strip() for s in private_file(path).splitlines() if s.strip() and not s.lstrip().startswith('#')]
    return lines in (['API_SERVER_KEY='+key], ['API_SERVER_KEY="'+key+'"'], ["API_SERVER_KEY='"+key+"'"])


def retire(root, scope):
    base = root/'organizations'/scope['company']
    receipt = base/'binding.json'
    if not receipt.exists():
        receipt = base/'preparing.json'
    if not receipt.exists():
        return
    binding = json.loads(private_file(receipt))
    check(same_destination(binding['scope'],scope))
    route = base/'route.key'
    profile = base/'.hermes/profiles'/binding['profile']
    env = profile/'.env'
    if route.exists():
        key = private_file(route)
        if env.exists():
            check(owns_env(env,key))
            env.unlink()
        route.unlink()
    check(not env.exists())
    provider.remove(profile)
    receipt.unlink()


class Runtime:
    def __init__(self, root, sockets, origin, model=None):
        self.model = model
        self.root, self.sockets, self.origin = root, sockets, origin
        self.gateway = self.pair = self.timer = None
        self.active = False

    async def run(self, scope, choice, credential, expires):
        check(re.fullmatch('[a-f0-9]{64}', credential))
        self.access = credential
        self.tenant = choice['tenant']
        self.expires = expires
        company, name = scope['company'], choice['profile']
        base = self.root / 'organizations' / company
        check(authorized_owner(base,choice['identity']))
        self.home = home = base / '.hermes'
        home.mkdir(mode=0o700, parents=True, exist_ok=True)
        check(home.resolve() == home and all(not (home/p).exists() and not (home/p).is_symlink()
                                            for p in ('auth.json','.env')))
        profile = home / 'profiles' / name
        external = self.root.parent/'profiles'/name
        check(not external.exists() and not external.is_symlink())
        if not (base/'owner.json').exists():
            with (base/'owner.json').open('x') as file:
                json.dump({'identity':choice['identity']},file)
        check(profile.resolve() == profile and (not (profile/'auth.json').exists() or
              (not self.model and (base/'binding.json').exists() and provider.owned(profile)['identity']==choice['identity']))
              and not (profile/'auth.json').is_symlink() and not (profile/'config.yaml').is_symlink())
        env = {k:os.environ[k] for k in ('PATH','UV_CACHE_DIR','HERMES_RUNTIME_DIR','PYTHONPATH') if k in os.environ}
        env.update(HOME=str(base), HERMES_HOME=str(home), TMPDIR=str(base),
                   HERMES_KANBAN_HOME=str(home), HERMES_KANBAN_BOARD=self.tenant,
                   HERMES_KANBAN_DISPATCH_IN_GATEWAY='0', PYTHONDONTWRITEBYTECODE='1')
        receipt = base / 'binding.json'
        binding = dict(scope=scope, profile=name, identity=choice['identity'], tenant=choice['tenant'],
                       fingerprint=hashlib.sha256(credential.encode()).hexdigest())
        if receipt.exists():
            check(not receipt.is_symlink())
            original = json.loads(private_file(receipt))
            check(same_destination(original['scope'], scope) and dict(original, scope=scope) == binding)
            credential = private_file(base / 'route.key')
        else:
            pending = base/'preparing.json'
            if pending.exists():
                check(json.loads(private_file(pending)) == binding)
            else:
                check(profile.is_dir() != choice['create'] and not (profile/'.env').exists()
                      and not (base/'route.key').exists())
                with pending.open('x') as file:
                    json.dump(binding,file)
            route = base/'route.key'
            if not route.exists():
                with route.open('x') as file:
                    file.write(secrets.token_hex(32))
            credential = private_file(route)
            if not (profile/'.env').exists():
                mode = 'create' if choice['create'] else 'existing'
                child = await spawn(env, here/'provision.py', name, mode, self.tenant, stdin=credential)
                try:
                    check(await asyncio.wait_for(child.wait(),125) == 0)
                finally:
                    await stop(child)
            check(owns_env(profile/'.env',credential))
            if choice['create'] and self.model:
                for field, value in self.model.items():
                    child = await spawn(dict(env,HERMES_HOME=str(profile)), '-m','hermes_cli.main',
                                        'config','set','model.'+field,value)
                    try:
                        check(await asyncio.wait_for(child.wait(),30) == 0)
                    finally:
                        await stop(child)
            child = await spawn(env, '-m','hermes_cli.main','config','set','gateway.multiplex_profiles','true')
            try:
                check(await asyncio.wait_for(child.wait(),30) == 0)
            finally:
                await stop(child)
            pending.rename(receipt)
        check(owns_env(profile/'.env',credential))
        check(profile.resolve() == profile and profile.is_dir() and self.tenant in boards(home))
        with socket.socket() as s:
            s.bind(('127.0.0.1',0))
            port = s.getsockname()[1]
        self.url = f'http://127.0.0.1:{port}/p/{name}'
        listener = dict(env, API_SERVER_ENABLED='true', API_SERVER_HOST='127.0.0.1',
                        API_SERVER_PORT=str(port), API_SERVER_KEY=secrets.token_hex(32))
        self.profile = profile
        self.has_login = (profile/'auth.json').exists()
        self.gateway = await spawn(listener, '-m','hermes_cli.main','gateway','run')
        async with ClientSession(timeout=ClientTimeout(total=2),trust_env=False) as session:
            for _ in range(120):
                check(self.gateway.returncode is None and time.time() < expires)
                try:
                    async with session.get(self.url+'/v1/models',headers={'Authorization':'Bearer '+credential},
                                           allow_redirects=False) as response:
                        if response.status == 200:
                            break
                except (ClientError, asyncio.TimeoutError):
                    pass
                await asyncio.sleep(.25)
            else:
                raise TimeoutError('Gateway indisponível')
        self.path = self.sockets / company
        self.upstream = credential
        self.pair = await spawn(dict(env,HERMES_HOME=str(profile),API_SERVER_KEY=credential,CLIPSPAN_PROOF_KEY=self.access,
                                     CLIPSPAN_LOCAL_MODEL=json.dumps(self.model),CLIPSPAN_BOARD_ORIGIN=scope['origin']),
                                here/'pair.py',company,choice['tenant'],scope['target'],self.origin,self.url,
                                '--transport',self.sockets,'--switch-user',scope['operator'],
                                '--agents-sha256',scope['digest'],'--approve',output=True)
        check((await asyncio.wait_for(self.pair.stdout.readline(),30)).strip() == b'READY paired')
        self.inode = self.path.lstat().st_ino
        check(expires > time.time())
        self.active = True
        self.timer = asyncio.get_running_loop().call_later(expires-time.time(),lambda: asyncio.create_task(self.close()))
        return dict(profile=name, tenant=choice['tenant'], origin=self.origin,
                    gateway=f'http://127.0.0.1:18642/p/{name}')

    async def close(self):
        self.active = False
        if self.timer:
            self.timer.cancel()
        await stop(self.pair)
        await stop(self.gateway)
        if hasattr(self, 'inode') and self.path.is_socket() and self.path.lstat().st_ino == self.inode:
            self.path.unlink()
