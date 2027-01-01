"""Run once on the Hermes host during installation, not once per profile."""
import json
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from hermes_constants import get_hermes_home

source = Path(__file__).resolve().parent
sys.path.insert(0, str(source / 'dashboard'))
from consent import valid_origin, check


def install(hermes, board, model):
    os.umask(0o077)
    for origin in (hermes, board):
        check(valid_origin(origin))
    home = Path(get_hermes_home())
    if home != Path.home() / '.hermes' or home.resolve() != home or hermes == board:
        raise ValueError('Instale no Hermes principal com origens distintas.')
    data = home / 'clipspan'
    if data.exists():
        check(data.resolve() == data and data.stat().st_uid == os.getuid() and not data.stat().st_mode & 0o077)
        check(json.loads((data / 'origins.json').read_text()) == dict(hermes=hermes, board=board, model=model))
        check((data / 'installed').is_file())
        installed = home / 'plugins' / 'clipspan' / 'dashboard'
        check(installed.resolve() == installed)
        for path in (source / 'dashboard').iterdir():
            if path.suffix in ('.js','.py','.json'):
                check((installed / path.name).read_bytes() == path.read_bytes())
        return
    data.mkdir(mode=0o700)
    with (data / 'origins.json').open('x') as f:
        json.dump(dict(hermes=hermes, board=board, model=model), f)
    with tempfile.TemporaryDirectory(dir=data) as stage:
        package = Path(stage) / 'clipspan'
        shutil.copytree(source / 'dashboard', package / 'dashboard', ignore=shutil.ignore_patterns('__pycache__'))
        (package / 'plugin.yaml').write_text('name: clipspan\nversion: 1.0.0\ndescription: Clipspan consent\n')
        (package / '__init__.py').write_text('def register(ctx):\n    pass\n')
        plugins = home / 'plugins'
        plugins.mkdir(mode=0o700, exist_ok=True)
        if plugins.is_symlink() or plugins.stat().st_mode & 0o022:
            raise PermissionError('Diretório de plugins inseguro.')
        shutil.copytree(package, plugins / 'clipspan')
        subprocess.run([sys.executable, '-m', 'hermes_cli.main', 'plugins', 'enable', 'clipspan', '--no-allow-tool-override'],
                       check=True, stdin=subprocess.DEVNULL, timeout=60)
        (data / 'installed').touch(exist_ok=False)


if __name__ == '__main__':
    issuer, panel, mount, *options = sys.argv[1:]
    model = None
    if options:
        flag, port, name = options
        check(flag == '--local-model' and re.fullmatch('[1-9][0-9]{3,4}', port) and 1024 <= int(port) <= 65535)
        check(re.fullmatch('[A-Za-z][A-Za-z0-9._/-]{0,99}', name))
        model = dict(base_url=f'http://127.0.0.1:{port}/v1', default=name, provider='custom')
    directory = Path(mount)
    check(len(os.fsencode(directory)) + 37 <= 107)
    check(directory.name == '.clipspan' and directory.resolve() == directory)
    directory.mkdir(mode=0o700, exist_ok=True)
    check(directory.is_dir() and directory.stat().st_uid == os.getuid() and not directory.stat().st_mode & 0o077)
    install(issuer, panel, model)
    from broker import serve
    serve(directory)
