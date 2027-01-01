"""Private worker channel. Only mount the socket directory, never the delegation database."""
import asyncio
import fcntl
import hmac
import re
import time
import json
import os
from pathlib import Path
import sys
from urllib.parse import urlencode
from aiohttp import web, ClientSession, ClientTimeout
from hermes_constants import get_hermes_home
from dashboard.consent import Ledger, check
from runtime import Runtime


def serve(directory):
    os.umask(0o077)
    root = Path(get_hermes_home()) / 'clipspan'
    for path in (directory, root):
        check(path == path.resolve() and path.is_dir() and path.stat().st_uid == os.getuid()
              and not path.stat().st_mode & 0o077)
    check(not root.is_relative_to(directory) and not directory.is_relative_to(root))
    lock = os.open(directory / 'signin.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    origins = json.loads((root / 'origins.json').read_text())
    db = Ledger(root / 'consent.db')
    running, jobs, busy = {}, {}, set()

    async def shutdown(company):
        task = jobs.pop(company, None)
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if company in running:
            await running.pop(company).close()

    async def cleanup(app):
        for company in list(running):
            await shutdown(company)

    async def relay(request):
        name, tail = request.match_info['profile'], request.match_info['tail']
        if not ((request.method == 'GET' and re.fullmatch('models|runs/[a-zA-Z0-9_-]+(?:/events)?',tail)) or
                (request.method == 'POST' and re.fullmatch('runs|runs/[a-zA-Z0-9_-]+/stop',tail))):
            raise web.HTTPForbidden()
        runtime = next((r for r in running.values() if r.active and r.url.endswith('/p/'+name)),None)
        if (not runtime or not hmac.compare_digest(request.headers.get('Authorization','').encode(),
                                                   ('Bearer '+runtime.access).encode()) or
                runtime.expires <= time.time() or runtime.gateway.returncode is not None or
                runtime.pair.returncode is not None):
            raise web.HTTPForbidden()
        async with ClientSession(timeout=ClientTimeout(total=1800), trust_env=False) as client:
            async with client.request(request.method, runtime.url+'/v1/'+tail, data=await request.read(),
                                      headers={'Authorization':'Bearer '+runtime.upstream,'Content-Type':'application/json'},
                                      allow_redirects=False) as reply:
                response = web.StreamResponse(status=reply.status, headers={'Content-Type':reply.headers.get('Content-Type','application/json')})
                await response.prepare(request)
                async for chunk in reply.content.iter_any():
                    if not runtime.active or runtime.expires <= time.time():
                        break
                    await response.write(chunk)
                return response

    async def command(request):
        try:
            check(request.content_type == 'application/json' and 0 < (request.content_length or 0) <= 4096)
            data = await request.json()
            scope = data['scope']
            check(scope['origin'] == origins['board'])
            op = request.match_info['op']
            company = scope['company']
            check(company not in busy)
            if op == 'begin':
                state = db.begin(scope, data['challenge'], data.get('returnPath'))
                return web.json_response(dict(state=state, url=origins['hermes'] + '/login?' +
                                              urlencode({'next': '/?clipspan=' + state})))
            if op == 'cancel':
                db.cancel(data['state'], scope)
                return web.json_response({'cancelled': True})
            if op == 'exchange':
                check(company not in jobs or jobs[company].done())
                handle = db.exchange(data['state'], scope, data['code'], data['verifier'], data.get('previous'))
                if company in running:
                    busy.add(company)
                    try:
                        await shutdown(company)
                    finally:
                        busy.discard(company)
                return web.json_response({'handle': handle})
            if op == 'resolve':
                choice = db.resolve(data['handle'], scope)
                return web.json_response({k: choice[k] for k in ('profile', 'tenant', 'create')})
            if op == 'status':
                db.resolve(data['handle'], scope)
                job = jobs[company]
                if not job.done():
                    return web.json_response({'pending': True})
                check(not job.cancelled() and job.exception() is None and running[company].active)
                return web.json_response(job.result())
            if op in ('prepare','revoke'):
                busy.add(company)
                try:
                    if op == 'revoke':
                        db.revoke(data['handle'], scope)
                        await shutdown(company)
                        return web.json_response({'revoked': True})
                    choice = db.resolve(data['handle'], scope)
                    if company in running:
                        check(hmac.compare_digest(running[company].access, data['credential']))
                        return web.json_response({'pending': not jobs[company].done()})
                    runtime = Runtime(root, directory, origins['hermes'], origins.get('model'))
                    async def prepare():
                        try:
                            return await runtime.run(scope, choice, data['credential'], choice['expires'])
                        except BaseException:
                            await runtime.close()
                            raise
                    running[company] = runtime
                    jobs[company] = asyncio.create_task(prepare())
                    return web.json_response({'pending': True})
                finally:
                    busy.discard(company)
        except (ValueError, TypeError, KeyError, AttributeError, PermissionError):
            raise web.HTTPForbidden() from None
        raise web.HTTPNotFound()

    app = web.Application(client_max_size=2*1024*1024)
    app.router.add_route('*','/p/{profile}/v1/{tail:.*}',relay)
    app.on_cleanup.append(cleanup)
    app.router.add_post('/{op}', command)
    socket = directory / 'signin'
    check(not socket.is_symlink() and (not socket.exists() or socket.is_socket()))
    web.run_app(app, path=str(socket), access_log=None, print=None)


if __name__ == '__main__':
    serve(Path(sys.argv[1]))
