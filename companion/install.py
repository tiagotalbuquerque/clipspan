"""One foreground service per trusted Hermes installation, never per profile."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from hermes_constants import get_hermes_home

source = Path(__file__).resolve().parent
sys.path.insert(0, str(source / 'dashboard'))
from consent import valid_origin, check


def inventory(root):
    check(root.resolve() == root and root.is_dir())
    result = {}
    for path in root.rglob('*'):
        check(not path.is_symlink())
        if path.is_dir() or '__pycache__' in path.parts:
            continue
        check(path.is_file() and path.stat().st_nlink == 1)
        result[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
    return result


def toggle(action):
    args = ['--no-allow-tool-override'] if action == 'enable' else []
    subprocess.run([sys.executable, '-m', 'hermes_cli.main', 'plugins', action, 'clipspan', *args],
                   check=True, stdin=subprocess.DEVNULL, timeout=60)


def stage(folder):
    package = folder / 'clipspan'
    shutil.copytree(source / 'dashboard', package / 'dashboard', ignore=shutil.ignore_patterns('__pycache__'))
    (package / 'plugin.yaml').write_text('name: clipspan\nversion: 1.0.0\ndescription: Clipspan consent\n')
    (package / '__init__.py').write_text('def register(ctx):\n    pass\n')
    return package


def maintain(home, settings, action):
    data, plugins = home/'clipspan', home/'plugins'
    plugin = plugins/'clipspan'
    plugins.mkdir(mode=0o700, exist_ok=True)
    check(plugins.resolve() == plugins and not plugins.stat().st_mode & 0o022)
    manifest = data/'installed'
    fresh = not data.exists()
    if fresh:
        check(action == 'serve' and not plugin.exists() and not plugin.is_symlink())
        data.mkdir(mode=0o700)
        (data/'origins.json').write_text(json.dumps(settings))
    else:
        check(data.resolve() == data and data.stat().st_uid == os.getuid() and not data.stat().st_mode & 0o077)
        check(json.loads((data/'origins.json').read_text()) == settings)
        check(inventory(plugin) == json.loads(manifest.read_text()))
    if action != 'serve':
        # Maintenance is offline: even expired reservations must first be revoked.
        with sqlite3.connect(data/'consent.db') as db:
            check(not db.execute('SELECT 1 FROM grants LIMIT 1').fetchone())
            check(not db.execute('SELECT 1 FROM requests WHERE expires > unixepoch() LIMIT 1').fetchone())
        check(not any((data/'organizations').glob('*/route.key')))
    with tempfile.TemporaryDirectory(dir=home) as tmp:
        candidate = stage(Path(tmp))
        wanted = inventory(candidate)
        if action == 'serve' and not fresh:
            check(inventory(plugin) == wanted)
            return
        if action == 'remove':
            check(inventory(plugin) == wanted)
            toggle('disable')
            plugin.rename(data/'disabled-plugin')
            data.rename(home/('clipspan-retired-' + Path(tmp).name))
            return
        previous = data/('previous-' + Path(tmp).name)
        if not fresh:
            plugin.rename(previous)
        try:
            candidate.rename(plugin)
            if fresh:
                toggle('enable')
            check(inventory(plugin) == wanted)
            receipt = Path(tmp)/'receipt'
            receipt.write_text(json.dumps(wanted))
            receipt.replace(manifest)
        except BaseException:
            if plugin.exists():
                plugin.rename(candidate)
            if previous.exists():
                previous.rename(plugin)
            raise


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('issuer')
    parser.add_argument('panel')
    parser.add_argument('mount', type=Path)
    parser.add_argument('--local-model', nargs=2)
    parser.add_argument('--grant-seconds', type=int, default=3600)
    parser.add_argument('--action', choices=('serve','update','remove'), default='serve')
    args = parser.parse_args()
    home = Path(get_hermes_home())
    check(home == Path.home()/'.hermes' and home.resolve() == home and home.is_dir())
    check(valid_origin(args.issuer) and args.issuer.startswith('https://') and valid_origin(args.panel)
          and args.issuer != args.panel and 60 <= args.grant_seconds <= 3600)
    model = None
    if args.local_model:
        port, name = args.local_model
        check(re.fullmatch('[1-9][0-9]{3,4}', port) and 1024 <= int(port) <= 65535)
        check(re.fullmatch('[A-Za-z][A-Za-z0-9._/-]{0,99}', name))
        model = dict(base_url=f'http://127.0.0.1:{port}/v1', default=name, provider='custom')
    directory = args.mount
    check(len(os.fsencode(directory)) + 37 <= 107)
    check(directory.name == '.clipspan' and directory.resolve() == directory)
    check(not home.is_relative_to(directory) and not directory.is_relative_to(home))
    directory.mkdir(mode=0o700, exist_ok=True)
    check(directory.is_dir() and directory.stat().st_uid == os.getuid() and not directory.stat().st_mode & 0o077)
    lock = os.open(home/'.clipspan.lock', os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    settings = dict(hermes=args.issuer, board=args.panel, model=model, lifetime=args.grant_seconds)
    maintain(home, settings, args.action)
    if args.action == 'serve':
        from broker import serve
        serve(directory)
    else:
        print('Clipspan:', args.action, 'OK')


if __name__ == '__main__':
    main()
