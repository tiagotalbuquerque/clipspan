"""Provider sign-in runs only in the isolated organization, never in the worker."""
import base64
import fcntl
import json
import os
from pathlib import Path
import re
import sys
import time
from contextlib import contextmanager, redirect_stdout

import importlib.util
spec = importlib.util.spec_from_file_location('clipspan_ledger',Path(__file__).with_name('consent.py'))
ledger = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ledger)
Ledger, check, digest, authorized_owner = ledger.Ledger, ledger.check, ledger.digest, ledger.authorized_owner

PROVIDER = 'openai-codex'
MODEL = 'gpt-5.4'
ISSUER = 'https://auth.openai.com'


def destination(root, name, identity):
    live = Ledger(root/'consent.db').recover(name)
    check(live and live[1]['identity'] == identity)
    scope, choice = live
    settings = json.loads((root/'origins.json').read_text())
    check(not settings.get('model') and scope['origin'] == settings['board'])
    base = root/'organizations'/scope['company']
    check((base/'owner.json').is_file() and authorized_owner(base,identity))
    receipt = base/'binding.json'
    check(receipt.resolve() == receipt and receipt.is_file())
    binding = json.loads(receipt.read_text())
    check(binding['scope'] == scope and all(binding[k] == choice[k] for k in ('identity','profile','tenant')))
    home = base/'.hermes/profiles'/name
    check(home.resolve() == home and home.is_dir() and home.stat().st_uid == os.getuid() and not home.stat().st_mode & 0o077)
    for file in (home.parent.parent/'auth.json',home.parent.parent/'.env'):
        check(not file.exists() and not file.is_symlink())
    check(not (home/'config.yaml').is_symlink())
    return home, identity, digest(json.dumps(live,sort_keys=True))


@contextmanager
def locked(home):
    with os.fdopen(os.open(home/'.provider-lock',os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600),'r+') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        yield


def subject(tokens):
    # Metadata from Hermes' direct TLS exchange, never a browser-supplied token.
    parts = tokens['access_token'].split('.')
    check(len(parts)==3 and tokens['refresh_token'])
    claims = json.loads(base64.urlsafe_b64decode(parts[1]+'==='))
    check(claims.get('iss','').rstrip('/') == ISSUER and claims.get('sub') and claims['exp'] > time.time()+60)
    return digest(claims['sub'])


def owned(home):
    marker = home/'.clipspan-provider'
    auth = home/'auth.json'
    for path in (marker,auth):
        check(not path.is_symlink())
        if path.exists():
            st = path.stat()
            check(path.is_file() and st.st_uid == os.getuid() and not st.st_mode & 0o077 and st.st_nlink == 1)
    if not marker.exists():
        check(not auth.exists())
        return None
    info = json.loads(marker.read_text())
    check(info['profile'] == home.name and info['company'] == home.parents[2].name)
    return info


def remove(home):
    if not home.exists():
        return
    check(home.resolve()==home)
    with locked(home):
        if owned(home):
            (home/'auth.json').unlink(missing_ok=True)
            (home/'.clipspan-provider').unlink()


def commit(root, dest, tokens):
    from hermes_cli.auth import _save_codex_tokens, _auth_file_path
    from hermes_cli.config import set_config_value
    home, identity, _ = dest
    account = subject(tokens)
    check(Path(_auth_file_path()) == home/'auth.json' and Path.home() == home.parents[2])
    with locked(home):
        check(destination(root,home.name,identity) == dest)
        old = owned(home)
        info = dict(company=home.parents[2].name,profile=home.name,identity=identity,account=account)
        if old:
            check(old == info)
        else:
            with (home/'.clipspan-provider').open('x') as f:
                os.fchmod(f.fileno(),0o600)
                json.dump(info,f)
        with redirect_stdout(sys.stderr):
            set_config_value('model.provider',PROVIDER)
            set_config_value('model.default',MODEL)
        check(destination(root,home.name,identity) == dest)
        _save_codex_tokens({k:tokens[k] for k in ('access_token','refresh_token')})


def ready(home):
    from hermes_cli.auth import _auth_file_path
    from hermes_cli.auth_codex import _read_codex_tokens
    from hermes_cli.config import load_config_readonly
    from hermes_cli.runtime_provider import resolve_runtime_provider
    info = owned(home)
    check(info and Path(_auth_file_path()) == home/'auth.json' and (home/'auth.json').is_file())
    check(destination(home.parents[4],home.name,info['identity'])[0] == home)
    model = load_config_readonly()['model']
    check(model['provider'] == PROVIDER and model['default'] == MODEL and not model.get('base_url'))
    tokens = _read_codex_tokens()['tokens']
    check(subject(tokens) == info['account'])
    resolved = resolve_runtime_provider(requested=PROVIDER,target_model=MODEL)
    return (resolved['provider'] == PROVIDER and resolved['api_key'] == tokens['access_token'] and
            resolved['base_url'].rstrip('/') == 'https://chatgpt.com/backend-api/codex')


def login():
    from hermes_cli import auth_codex as native
    os.umask(0o077)
    home = Path(os.environ['HERMES_HOME'])
    root = home.parents[4]
    dest = destination(root,home.name,sys.argv[1])
    check(dest[0] == home and dest[2] == sys.argv[2])
    client = native.CODEX_OAUTH_CLIENT_ID
    with redirect_stdout(sys.stderr):
        device = native._codex_request_device_code(ISSUER,client)
    code = device['user_code']
    check(re.fullmatch('[A-Z0-9-]{6,20}',code))
    print(code,flush=True)
    approval = native._codex_poll_authorization_code(ISSUER,device_auth_id=device['device_auth_id'],
                                                     user_code=code,poll_interval=device['interval'])
    commit(root,dest,native._codex_exchange_authorization_code(ISSUER,client,approval))


if __name__ == '__main__':
    login()
