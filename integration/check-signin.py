"""One reviewed archive, no production volumes, services or credentials."""
import argparse
import hashlib
import io
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
import tarfile
import tempfile
import fcntl
import secrets

qa = Path('.qa-local').resolve(strict=True)
parser = argparse.ArgumentParser()
parser.add_argument('package', type=Path)
parser.add_argument('sha256')
parser.add_argument('mode', choices=['verify-package', 'preflight', 'local', 'docker'], nargs='?', default='preflight')
parser.add_argument('--verify-package', action='store_true')
args = parser.parse_args()
if args.verify_package:
    args.mode = 'verify-package'
if not __debug__ or not args.package.resolve(strict=True).is_relative_to(qa):
    sys.exit('Use a local lab archive without Python optimization')
os.umask(0o077)
lock = (qa/'check-docker.lock').open('a')
fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
data = args.package.read_bytes()
if hashlib.sha256(data).hexdigest() != args.sha256:
    sys.exit('Archive digest mismatch')
with tempfile.TemporaryDirectory(dir=qa, prefix='j') as lab:
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
        files = archive.getmembers()
        names = {f.name for f in files}
        assert len(names) == len(files) and sum(f.size for f in files) < 32*1024**2
        assert all(f.isfile() and f.name.startswith('package/') and not any(
            p.startswith('.') for p in Path(f.name).parts) for f in files)
        for name in ('package.json','dist/ui/index.js','dist/worker.js','dist/manifest.js',
                     'companion/install.py','companion/clipspan.service','companion/runtime.py','companion/broker.py','companion/provision.py',
                     'companion/pair.py','companion/cards.py','companion/dashboard/provider.py',
                     'companion/dashboard/plugin_api.py','companion/dashboard/landing.js',
                     'companion/dashboard/consent.py','companion/dashboard/manifest.json'):
            assert 'package/'+name in names, name
        archive.extractall(lab,filter='data')
        (Path(lab)/'package').rename(Path(lab)/'p')
        assert len(os.fsencode(lab+'/p/.clipspan/')) + 36 <= 107, 'Shorter workspace needed for Unix sockets'
    print('PASS package',args.sha256,len(names),'files',flush=True)
    if args.mode == 'verify-package':
        sys.exit(0)
    node = shutil.which('node')
    assert sp.check_output([node,'-v']).startswith(b'v24.') and shutil.which('openssl')
    for path in ('pc/node_modules/@paperclipai/server/dist/index.js','node_modules/playwright-core/index.mjs',
                 'hermes-clean/hermes_cli/web_dist/index.html','consent-tools'):
        assert (qa/path).exists(), path
    for file in ('signin-board','signin-host','signin-browser'):
        sp.run([node,'--check',f'integration/{file}.mjs'],check=True)
    browsers = Path.home()/'.cache/ms-playwright'
    assert any(browsers.glob('chromium-*/chrome-linux/chrome'))
    assert hashlib.sha256((qa/'llama/llama-server').read_bytes()).hexdigest() == '94f7214980c143d7d657692b162a00505153eec44682fd48a596d868bdb2a2b3'
    assert hashlib.sha256((qa/'stories.gguf').read_bytes()).hexdigest() == '66967fbece6dbe97886593fdbb73589584927e29119ec31f08090732d1861739'
    available = int(re.search(r'MemAvailable:\s+(\d+)', Path('/proc/meminfo').read_text())[1])//1024
    print('Preflight:', available, 'MiB available',flush=True)
    if args.mode == 'preflight':
        sys.exit(0)
    docker = args.mode == 'docker'
    assert available > (4608 if docker else 3456) and shutil.disk_usage(qa).free > 2*1024**3
    image = ''
    if docker:
        image = os.environ['CLIPSPAN_IMAGE']
        assert re.fullmatch('sha256:[0-9a-f]{64}',image) and not os.getenv('DOCKER_HOST')
        assert sp.check_output(['docker','context','show']).strip() == b'default'
        assert sp.check_output(['docker','image','inspect','--format','{{.Id}}',image]).decode().strip() == image
    name = 'clipspan-test-'+secrets.token_hex(16)
    cmd = ['systemd-run','--user','--quiet','--wait','--pipe','--collect','--working-directory='+os.getcwd(),
           '-p','MemoryHigh='+('1550M' if docker else '2700M'),'-p','MemoryMax='+('1900M' if docker else '3G'),
           '-p','MemorySwapMax=128M','-p','RuntimeMaxSec=550','-p','KillMode=control-group',
           '/usr/bin/env','-i','PATH='+os.environ['PATH'],'HOME='+lab,'TMPDIR='+lab,'PLAYWRIGHT_BROWSERS_PATH='+str(browsers),
           node,'--max-old-space-size=320','integration/signin-host.mjs',sys.executable,image,name]
    try:
        result = sp.run(cmd,timeout=600)
    finally:
        # A daemon-owned process can outlive the systemd scope on timeout.
        if docker:
            query = ['docker','ps','--filter','label=clipspan.lab='+name,'--format','{{.Names}}']
            if name in sp.check_output(query,timeout=10).decode().splitlines():
                sp.run(['docker','stop','-t','20',name],check=True,timeout=35)
            assert name not in sp.check_output(query,timeout=10).decode().splitlines()
    assert hashlib.sha256(args.package.read_bytes()).hexdigest() == args.sha256
    sys.exit(result.returncode)
