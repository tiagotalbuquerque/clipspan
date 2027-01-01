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
from dashboard.consent import Ledger, boards, check, digest
from runtime import Runtime, retire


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
    db = Ledger(root / 'consent.db', lifetime=origins.get('lifetime',3600))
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

    def healthy(runtime):
        return (runtime.active and runtime.expires > time.time() and runtime.gateway.returncode is None
                and runtime.pair.returncode is None and runtime.tenant in boards(runtime.home))

    async def ensure(scope, choice, credential):
        company = scope['company']
        if company in running:
            current = running[company]
            if not jobs[company].done() or (healthy(current) and current.has_login == (current.profile/'auth.json').exists()):
                check(hmac.compare_digest(running[company].access, credential))
                return jobs[company]
            await shutdown(company)
        runtime = Runtime(root, directory, origins['hermes'], origins.get('model'))
        runtime.access = credential
        async def prepare():
            try:
                return await runtime.run(scope, choice, credential, choice['expires'])
            except BaseException:
                await runtime.close()
                raise
        running[company] = runtime
        jobs[company] = asyncio.create_task(prepare())
        return jobs[company]

    async def relay(request):
        name, tail = request.match_info['profile'], request.match_info['tail']
        if not ((request.method == 'GET' and re.fullmatch('models|runs/[a-zA-Z0-9_-]+(?:/events)?',tail)) or
                (request.method == 'POST' and re.fullmatch('runs|runs/[a-zA-Z0-9_-]+/stop',tail))):
            raise web.HTTPForbidden()
        live = db.recover(name)
        if not live or not re.fullmatch(r'Bearer [a-f0-9]{64}',request.headers.get('Authorization','')):
            raise web.HTTPForbidden()
        scope, choice = live
        company = scope['company']
        home = root/'organizations'/company/'.hermes'
        if company in busy or scope['origin'] != origins['board'] or choice['tenant'] not in boards(home):
            raise web.HTTPForbidden()
        token = request.headers['Authorization'][7:]
        if company not in running or jobs[company].done() and not healthy(running[company]):
            receipt = root/'organizations'/company/'binding.json'
            if (receipt.resolve() != receipt or not receipt.is_file() or
                    not hmac.compare_digest(json.loads(receipt.read_text())['fingerprint'],digest(token))):
                raise web.HTTPForbidden()
            busy.add(company)
            try:
                await ensure(scope,choice,token)
            finally:
                busy.discard(company)
        runtime = running[company]
        if not hmac.compare_digest(runtime.access,token):
            raise web.HTTPForbidden()
        await asyncio.shield(jobs[company])
        if not healthy(runtime) or db.recover(name) != live:
            raise web.HTTPForbidden()
        body = await request.read()
        if not healthy(runtime) or company in busy or running.get(company) is not runtime or db.recover(name) != live:
            raise web.HTTPForbidden()
        if tail == 'runs':
            try:
                payload = json.loads(body)
                if not isinstance(payload,dict) or any(key in payload for key in (
                        'provider','base_url','api_key','profile','toolsets','tools','model_provider','route')):
                    raise web.HTTPForbidden()
                if not origins.get('model'):
                    from dashboard.provider import MODEL, owned
                    if (not runtime.has_login or payload.get('model',MODEL) != MODEL or
                            not (runtime.profile/'auth.json').is_file() or
                            owned(runtime.profile)['identity'] != choice['identity']):
                        raise web.HTTPForbidden()
            except ValueError:
                raise web.HTTPBadRequest() from None
        async with ClientSession(timeout=ClientTimeout(total=1800), trust_env=False) as client:
            async with client.request(request.method, runtime.url+'/v1/'+tail, data=body,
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
                check(not job.cancelled() and job.exception() is None and healthy(running[company]))
                return web.json_response(job.result())
            if op in ('prepare','revoke'):
                busy.add(company)
                try:
                    if op == 'revoke':
                        db.revoke(data['handle'], scope)
                        await shutdown(company)
                        retire(root,scope)
                        return web.json_response({'revoked': True})
                    choice = db.resolve(data['handle'], scope)
                    job = await ensure(scope, choice, data['credential'])
                    return web.json_response({'pending': not job.done()})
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
