"""Install a reviewed release from a private local directory. Python 3.12+."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile


def install(archive):
    os.umask(0o077)
    sums = archive.with_name('SHA256SUMS').read_text().splitlines()
    matches = [line[:64] for line in sums if re.fullmatch(
        r'[a-fA-F0-9]{64} [ *]' + re.escape(archive.name), line)]
    data = archive.read_bytes()
    if len(matches) != 1 or hashlib.sha256(data).hexdigest() != matches[0].lower():
        raise SystemExit('Soma ausente, duplicada ou divergente. Nada instalado.')
    with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as tar:
        names = set()
        for member in tar:
            path = Path(member.name)
            if (not member.isfile() or len(path.parts) < 2 or path.parts[0] != 'package'
                    or '..' in path.parts or path in names or '.clipspan' in path.parts):
                raise SystemExit('Entrada inesperada no pacote.')
            names.add(path)
        meta = json.load(tar.extractfile('package/package.json'))
        version = meta['version']
        if (meta['name'] != 'paperclip-plugin-clipspan' or not re.fullmatch(r'\d+\.\d+\.\d+(?:-rc\.\d+)?', version)
                or not all(Path('package', f) in names for f in (
                    'dist/worker.js', 'dist/manifest.js', 'dist/ui/index.js', 'dist/connect.js', 'companion/pair.py'))):
            raise SystemExit('Pacote incompatível. Confira a versão do Clipspan.')
        dest = archive.resolve().parent / ('clipspan-' + version)
        if dest.exists():
            raise SystemExit('Diretório já existe. Não sobrescreva uma instalação anterior.')
        dest.mkdir(mode=0o700)
        tar.extractall(dest, filter='data')
    subprocess.run(['paperclipai', 'plugin', 'install', str(dest / 'package'), '--local'], check=True)
    print('Abra Clipspan na barra lateral. Mantenha o diretório:', dest / 'package')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Confere SHA256SUMS e instala o pacote local do Clipspan.')
    parser.add_argument('pacote', type=Path)
    try:
        install(parser.parse_args().pacote)
    except (OSError, tarfile.TarError, KeyError, ValueError, subprocess.CalledProcessError):
        raise SystemExit('Instalação não confirmada. Confira o pacote, a CLI, o acesso administrativo e o estado do plugin antes de repetir.')
