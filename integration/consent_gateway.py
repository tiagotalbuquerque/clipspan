"""Hermes CLI, disposable multiplex gateway and a synthetic profile. Never invokes a model."""
from pathlib import Path
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import httpx

root = Path(__file__).resolve().parents[1]
with tempfile.TemporaryDirectory(dir=root / '.qa-local') as lab:
    home = Path(lab) / '.hermes'
    home.mkdir(mode=0o700)
    env = dict(HOME=lab, HERMES_HOME=str(home), PATH=os.environ['PATH'], TMPDIR=lab,
               HERMES_RUNTIME_DIR=str(root / '.qa-local/consent-tools'),
               UV_CACHE_DIR=str(root / '.qa-local/consent-cache'),
               PYTHONDONTWRITEBYTECODE='1', HERMES_KANBAN_DISPATCH_IN_GATEWAY='0')
    if (root / '.qa-local/hermes-clean/hermes_cli').is_dir():
        env['PYTHONPATH'] = str(root / '.qa-local/hermes-clean')
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    provision = root / 'companion/provision.py'
    assert provision.exists(), 'no supported profile provisioning'
    key = secrets.token_hex(32)
    subprocess.run([sys.executable, str(provision), 'test-ceo', 'create','org-'+home.parent.name], env=env, cwd=lab,
                   input=key.encode(), check=True, timeout=125)
    profile = home / 'profiles/test-ceo'
    assert (profile / 'SOUL.md').is_file() and not (profile/'auth.json').exists()
    assert (profile/'.env').is_file() and not (home / '.env').exists()
    assert not (profile/'.env').stat().st_mode & 0o077
    duplicate = subprocess.run([sys.executable, str(provision), 'test-ceo', 'create','org-'+home.parent.name], env=env, cwd=lab,
                               input=secrets.token_hex(32).encode(), timeout=40, stderr=subprocess.DEVNULL)
    assert duplicate.returncode
    print('PASS isolated creation and collision refusal')
    existing = home/'profiles/test-existing'
    existing.mkdir(mode=0o700)
    (existing/'SOUL.md').write_text('Existing instructions')
    (existing/'config.yaml').write_text('{}\n')
    subprocess.run([sys.executable,str(provision),existing.name,'existing','org-'+home.parent.name],
                   env=env,cwd=lab,input=secrets.token_hex(32).encode(),check=True,timeout=40)
    assert (existing/'SOUL.md').read_text() == 'Existing instructions'
    assert (existing/'config.yaml').read_text() == '{}\n'
    assert not (existing/'auth.json').exists()
    print('PASS eligible existing profile, instructions and configuration unchanged')
    env.update(API_SERVER_ENABLED='true', API_SERVER_HOST='127.0.0.1', API_SERVER_PORT=str(port),
               API_SERVER_KEY=secrets.token_hex(32))
    cli = [sys.executable, '-m', 'hermes_cli.main']
    subprocess.run([*cli,'config','set','gateway.multiplex_profiles','true'], check=True, env=env, cwd=lab,
                   stdout=subprocess.DEVNULL, timeout=25)
    proc = subprocess.Popen([*cli,'gateway','run'], env=env, cwd=lab, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        with httpx.Client(base_url=f'http://127.0.0.1:{port}', trust_env=False) as c:
            for _ in range(120):
                assert proc.poll() is None, 'gateway stopped'
                try:
                    res = c.get('/p/test-ceo/v1/models', headers={'Authorization':'Bearer '+key})
                    if res.status_code == 200: break
                except httpx.ConnectError:
                    pass
                time.sleep(.25)
            else:
                raise AssertionError(('profile listener',res.status_code if 'res' in locals() else 'unreachable'))
            assert c.get('/v1/models',headers={'Authorization':'Bearer '+key}).status_code in (401,403)
            assert c.get('/p/test-ceo/v1/models',headers={'Authorization':'Bearer '+env['API_SERVER_KEY']}).status_code in (401,403)
            print('PASS live multiplex gateway, profile key distinct from listener')
            from uuid import uuid4
            from concurrent.futures import ThreadPoolExecutor
            company, agent = str(uuid4()), str(uuid4())
            sockets = Path(lab) / '.clipspan'
            sockets.mkdir(mode=0o700)
            scope = dict(companyId=company, tenant='org-'+company, origin='https://hermes.example.org',
                         target=agent, profile='test-ceo', gateway=f'http://127.0.0.1:{port}/p/test-ceo')
            companion = root / 'companion/pair.py'
            pair_env = {k:v for k,v in env.items() if not k.startswith('API_SERVER_')}
            pair_env.update(HERMES_HOME=str(profile), API_SERVER_KEY=key)
            paired = subprocess.Popen([sys.executable, str(companion), company, scope['tenant'], agent,
                                       scope['origin'], scope['gateway'], '--transport', str(sockets),
                                       '--switch-user', 'test-admin', '--agents-sha256', 'b'*64, '--approve'],
                                      env=pair_env, cwd=lab, stdout=subprocess.PIPE)
            try:
                with ThreadPoolExecutor() as pool:
                    line = pool.submit(paired.stdout.readline).result(timeout=25)
                    assert line.strip() == b'READY paired', 'profile proof missing'
                with httpx.Client(transport=httpx.HTTPTransport(uds=str(sockets/company)),base_url='http://localhost') as client:
                    assert client.post('/check',json=scope).status_code == 200
                    assert client.post('/check',json=dict(scope,companyId=str(uuid4()))).status_code == 403
                    print('PASS session identity on real gateway and company refusal')
            finally:
                paired.terminate()
                paired.wait(timeout=10)
    finally:
        proc.terminate()
        proc.wait(timeout=20)
        # The CLI launcher may exit ahead of the supervised listener.
        for _ in range(100):
            with socket.socket() as probe:
                if probe.connect_ex(('127.0.0.1', port)) != 0:
                    break
            time.sleep(.1)
        else:
            raise AssertionError('gateway still serving')
        time.sleep(2)
