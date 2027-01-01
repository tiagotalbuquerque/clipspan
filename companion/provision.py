"""Install only a new profile credential. Never replace an operator's .env."""
import os
from pathlib import Path
import re
import subprocess
import sys
from hermes_constants import get_hermes_home


def provision(name, operation, group, key):
    os.umask(0o077)
    home = Path(get_hermes_home())
    if home != Path.home()/'.hermes' or home.resolve() != home or home.stat().st_uid != os.getuid():
        raise PermissionError('Perfil principal necessário')
    if not re.fullmatch('[a-z][a-z0-9_-]{0,62}', name) or name in ('default','hermes','new'):
        raise ValueError('Perfil inválido')
    if not re.fullmatch('[a-f0-9]{64}', key):
        raise ValueError('Credencial inválida')
    from hermes_cli import kanban_db as kb
    from dashboard.consent import boards, check
    check(kb.kanban_home() == home)
    if group not in boards(home):
        check(group == 'org-'+home.parent.name and not kb.board_dir(group).exists()
              and not kb.board_dir(group).is_symlink())
        kb.create_board(group, name='Organização')
    check(group in boards(home))
    profiles = home / 'profiles'
    profiles.mkdir(mode=0o700, exist_ok=True)
    target = profiles / name
    if profiles.is_symlink() or profiles.stat().st_mode & 0o022 or target.is_symlink():
        raise PermissionError('Diretório inseguro')
    if operation == 'create':
        if (home / 'auth.json').exists() or (home / 'auth.json').is_symlink():
            raise PermissionError('Use uma raiz sem credenciais compartilhadas.')
        if target.exists():
            raise FileExistsError(name)
        subprocess.run([sys.executable, '-m', 'hermes_cli.main', 'profile', 'create', name,
                        '--no-alias', '--no-credentials', '--no-skills', '--isolated-auth'],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, check=True, timeout=110)
    elif operation != 'existing':
        raise ValueError('Operação inválida')
    if (target.resolve() != target or target.stat().st_uid != os.getuid() or target.stat().st_mode & 0o077
            or (target / '.clipspan.lock').is_symlink()):
        raise PermissionError('Perfil indisponível')
    soul = target / 'SOUL.md'
    if operation == 'create' and not soul.exists():
        with soul.open('x') as f:
            f.write('# Perfil isolado\n')
    if not soul.is_file() or soul.is_symlink():
        raise PermissionError('Instruções indisponíveis')
    if operation == 'create':
        soul.chmod(0o600)
    envfile = target / '.env'
    if envfile.is_symlink() or (operation == 'existing' and envfile.exists()):
        raise PermissionError('Perfil já configurado')
    os.environ['HERMES_HOME'] = str(target)
    if Path(get_hermes_home()).resolve() != target:
        raise PermissionError('Escopo de credencial inválido')
    from hermes_cli.gateway_setup_wizard import save_env_values
    save_env_values(API_SERVER_KEY=key)


if __name__ == '__main__':
    provision(*sys.argv[1:], sys.stdin.read(65))
