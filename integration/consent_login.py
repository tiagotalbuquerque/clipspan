"""Disposable, loopback-only Hermes login. No inherited credentials or test auth middleware."""
import hashlib
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tempfile
import time
from uuid import uuid4
import httpx

root = Path(__file__).resolve().parents[1]

with tempfile.TemporaryDirectory(dir=root / '.qa-local') as lab:
    home = Path(lab) / '.hermes'
    home.mkdir(mode=0o700)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    origin = f'https://hermes.example.test:{port}'
    board = 'https://board.example.org'
    env = dict(HOME=lab, HERMES_HOME=str(home), PATH=os.environ['PATH'], TMPDIR=lab,
               HERMES_RUNTIME_DIR=str(root / '.qa-local/consent-tools'),
               UV_CACHE_DIR=str(root / '.qa-local/consent-cache'),
               PYTHONDONTWRITEBYTECODE='1', HERMES_KANBAN_DISPATCH_IN_GATEWAY='0')
    if (root / '.qa-local/hermes-clean/hermes_cli').is_dir():
        env['PYTHONPATH'] = str(root / '.qa-local/hermes-clean')
    install = Path(os.environ.get('CLIPSPAN_UNPACKED',root)) / 'companion/install.py'
    assert install.is_file(), 'host installation not packaged'
    sockets = Path(lab) / '.clipspan'
    launch = [sys.executable, str(install), origin, board, str(sockets)]
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        model_port = str(sock.getsockname()[1])
    launch.extend(['--grant-seconds','90','--local-model',model_port,'stories'])
    broker = subprocess.Popen(launch, cwd=lab, env=env)
    for _ in range(1400):
        assert broker.poll() is None, 'host installer did not start broker'
        if (sockets / 'signin').is_socket():
            break
        time.sleep(.05)
    ipc = httpx.Client(transport=httpx.HTTPTransport(uds=str(sockets / 'signin')), base_url='http://localhost',timeout=160)
    def call(op, **body):
        result = ipc.post('/'+op, json=dict(scope=scope, **body))
        assert result.status_code == 200, (op, result.status_code)
        return result.json()
    env.update(HERMES_DASHBOARD_PUBLIC_URL=origin, HERMES_DASHBOARD_BASIC_AUTH_USERNAME='tester',
               HERMES_DASHBOARD_BASIC_AUTH_PASSWORD=secrets.token_hex(32),
               HERMES_DASHBOARD_BASIC_AUTH_SECRET=secrets.token_hex(32))
    scope = dict(company=str(uuid4()), target=str(uuid4()), origin=board, operator='board-admin', digest='a'*64)
    verifier = secrets.token_hex(32)
    challenge = hashlib.sha256(verifier.encode()).hexdigest()
    state = call('begin', challenge=challenge)['state']
    path = '/api/plugins/clipspan/consent/' + state
    landing = '/?clipspan=' + state
    proc = subprocess.Popen([sys.executable, '-u', '-m', 'hermes_cli.main', 'dashboard', '--isolated',
                             '--host', '127.0.0.1', '--port', str(port), '--no-open', '--skip-build'],
                            env=env, cwd=lab, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    try:
        with httpx.Client(base_url=f'http://127.0.0.1:{port}', trust_env=False,
                          headers={'Origin': origin, 'Host': origin.split('://')[1]}) as c:
            for _ in range(160):
                assert proc.poll() is None, 'Hermes stopped before login'
                try:
                    res = c.get(path)
                    break
                except httpx.ConnectError:
                    time.sleep(.25)
            else:
                result = subprocess.run(['ps', '-o', 'comm,wchan,rss', '--pid', str(proc.pid), '--ppid', str(proc.pid)], capture_output=True, text=True)
                print('DIAG', result.stdout.replace('\n',' ')[:170])
                raise TimeoutError('Hermes startup')
            assert res.status_code in (401, 403), ('anonymous', res.status_code)
            assert c.get('/login', params={'next': landing}).status_code == 200
            login = c.post('/auth/password-login', json=dict(provider='basic', username='tester',
                           password=env['HERMES_DASHBOARD_BASIC_AUTH_PASSWORD'], next=landing))
            assert login.status_code == 200 and login.json()['next'] == landing, ('login', login.status_code)
            assert c.get(landing).status_code == 200
            assert c.get('/api/auth/me').json()['provider'] == 'basic'
            page = c.get(path)
            assert page.status_code == 200 and scope['company'] in page.text, ('consent', page.status_code)
            print('PASS authenticated Hermes owner reached company-specific consent')
            rejected = c.post(path, data={'decision':'deny'}, headers={'Origin':board})
            assert rejected.status_code == 403, ('foreign origin', rejected.status_code)
            assert c.post(path, data={'decision':'deny'}).status_code == 200
            assert c.get(path).status_code == 403
            state = call('begin', challenge=challenge)['state']
            path = '/api/plugins/clipspan/consent/' + state
            page = c.get(path)
            import re
            csrf = re.search(r'name=csrf value="([a-f0-9]{64})"', page.text)
            assert csrf, 'approval missing'
            form = dict(csrf=csrf[1], decision='allow', tenant='org-'+scope['company'],
                        profile='new', name='test-ceo')
            accepted = c.post(path, data=form)
            assert accepted.status_code == 200, ('approve', accepted.status_code)
            code = re.search(r'"code": "([a-zA-Z0-9_-]{32})"', accepted.text)
            assert code and c.post(path, data=form).status_code == 403
            handle = call('exchange', state=state, code=code[1], verifier=verifier)['handle']
            deadline = time.monotonic()+91
            assert ipc.post('/exchange',json=dict(scope=scope,state=state,code=code[1],verifier=verifier)).status_code == 403
            assert call('resolve', handle=handle)['profile'] == 'test-ceo'
            assert ipc.post('/resolve', json=dict(scope=dict(scope, company=str(uuid4())), handle=handle)).status_code == 403
            credential = secrets.token_hex(32)
            assert call('prepare', handle=handle, credential=credential)['pending']
            for _ in range(190):
                paired = call('status', handle=handle)
                if not paired.get('pending'):
                    break
                time.sleep(1)
            assert paired['profile'] == 'test-ceo'
            route = '/p/test-ceo/v1/models'
            headers = {'Authorization':'Bearer '+credential}
            assert ipc.get(route,headers=headers).status_code == 200
            assert ipc.get(route).status_code == 403
            assert ipc.get('/p/test-ceo/api/sessions',headers=headers).status_code in (403,404)
            bridge = root / 'integration/route.mjs'
            assert bridge.exists(), 'missing Paperclip loopback transport'
            llama = root/'.qa-local/llama'
            model = subprocess.Popen([llama/'llama-server','-m',root/'.qa-local/stories.gguf','-a','stories',
                '-c','65536','--override-kv','llama.context_length=int:65536',
                '-b','128','-ub','64','--no-warmup','--grammar',r'root ::= "<|im_start|>assistant\n"? " "? [a-zA-Z]{1,8}',
                '-n','24','-t','1','-np','1','--host','127.0.0.1','--port',model_port,
                '--chat-template','chatml'],cwd=lab,env=dict(HOME=lab,PATH=env['PATH'],
                LD_LIBRARY_PATH=str(llama/'usr/lib/x86_64-linux-gnu')),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
            node = subprocess.Popen(['node',str(bridge),lab],cwd=lab,env=env,stdout=subprocess.PIPE)
            try:
                assert node.stdout.readline().strip() == b'READY'
                with httpx.Client(trust_env=False) as loop:
                    url = paired['gateway']+'/v1/models'
                    assert loop.get(url,headers=headers).status_code == 200
                    assert loop.get(url,headers=dict(headers,Origin=board)).status_code == 403
                    assert loop.get(url).status_code == 403
                    runs = paired['gateway']+'/v1/runs'
                    started = loop.post(runs,json={'input':'Hello'},headers=headers,timeout=30)
                    assert started.is_success, started.status_code
                    rid = started.json()['run_id']
                    for _ in range(120):
                        result = loop.get(runs+'/'+rid,headers=headers).json()
                        if result['status'] not in ('queued','pending','running','in_progress','accepted'):
                            break
                        time.sleep(.5)
                    assert result['status']=='completed' and result.get('output','').strip(), result['status']
                    print('PASS nonempty local inference via adapter /v1/runs')
            finally:
                model.terminate()
                model.wait(timeout=10)
                node.terminate()
                node.wait(timeout=5)
            proof = dict(companyId=scope['company'], target=scope['target'], origin=origin,
                         profile=paired['profile'], gateway=paired['gateway'], tenant=form['tenant'])
            with httpx.Client(transport=httpx.HTTPTransport(uds=str(sockets/scope['company'])),base_url='http://localhost') as local:
                assert local.post('/check', json=proof).status_code == 200
                assert local.post('/check', json=dict(proof, target=str(uuid4()))).status_code == 403
            print('PASS sign-in to real gateway and target proof')
            broker.terminate()
            broker.wait(timeout=35)
            assert not (sockets / scope['company']).exists()
            broker = subprocess.Popen(launch, cwd=lab,
                                      env={k:v for k,v in env.items() if not k.startswith('HERMES_DASHBOARD')})
            for _ in range(200):
                try:
                    if ipc.post('/resolve',json=dict(scope=scope,handle=handle)).status_code == 200:
                        break
                except httpx.TransportError:
                    time.sleep(.05)
            assert ipc.get(route,headers={'Authorization':'Bearer '+secrets.token_hex(32)}).status_code == 403
            assert ipc.get(route,headers=headers).status_code == 200
            print('PASS authorized route recovers without UI after restart')
            folder = home/'clipspan/organizations'/scope['company']/'.hermes/kanban/boards'/form['tenant']
            marker = folder/'board.json'
            marker.rename(folder/'retired')
            assert ipc.get(route,headers=headers).status_code == 403
            (folder/'retired').rename(marker)
            time.sleep(max(0,deadline-time.monotonic()))
            assert ipc.get(route,headers=headers).status_code == 403
            assert ipc.post('/resolve',json=dict(scope=scope,handle=handle)).status_code == 403
            print('PASS real expiry after 90 seconds, replay refused')
            state = call('begin',challenge=challenge)['state']
            path = '/api/plugins/clipspan/consent/' + state
            page = c.get(path)
            assert '<option>test-ceo</option>' in page.text, 'existing organization profile not selectable'
            form.update(csrf=re.search(r'name=csrf value="([a-f0-9]{64})"',page.text)[1],profile='test-ceo',name='')
            accepted = c.post(path,data=form)
            code = re.search(r'"code": "([a-zA-Z0-9_-]{32})"', accepted.text)
            assert code, 'renewal requires consent'
            handle = call('exchange', state=state, code=code[1], verifier=verifier, previous=handle)['handle']
            call('prepare', handle=handle,credential=credential)
            for _ in range(90):
                if not call('status',handle=handle).get('pending'):
                    break
                time.sleep(1)
            assert ipc.get(route,headers=headers).status_code == 200
            print('PASS broker restart, existing profile, renewed authorization')
            call('revoke', handle=handle)
            base = home/'clipspan/organizations'/scope['company']
            assert not (base/'route.key').exists()
            assert not (base/'.hermes/profiles/test-ceo/.env').exists()
            assert ipc.get(route,headers=headers).status_code == 403
            assert not (sockets / scope['company']).exists()
            assert ipc.post('/resolve', json=dict(scope=scope, handle=handle)).status_code == 403
            print('PASS foreign origin refused, denial, approval, one-shot exchange and revoke')
    finally:
        ipc.close()
        broker.terminate()
        broker.wait(timeout=35)
        proc.terminate()
        errors, _ = proc.communicate(timeout=15)
        time.sleep(1)
        if sys.exc_info()[0]:
            for line in errors.decode(errors='replace').splitlines()[-6:]:
                if not any(word in line.lower() for word in ('token', 'password', 'secret', 'cookie', 'http://', 'https://')):
                    print(line[:100])
