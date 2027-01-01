"""Host-private delegation store. Never put this file's database in the shared mount."""
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time
from urllib.parse import urlsplit
from contextlib import contextmanager
from uuid import UUID


def check(value):
    if not value:
        raise PermissionError('Autorização inválida ou expirada.')


def digest(text):
    return hashlib.sha256(text.encode('utf8')).hexdigest()


def valid_origin(origin):
    if not re.fullmatch(r'(?:https://[a-z0-9.-]+|http://127\.0\.0\.1)(?::[1-9][0-9]{0,4})?', origin):
        return False
    parsed = urlsplit(origin)
    return parsed.port != (443 if parsed.scheme == 'https' else 80) and all(
        re.fullmatch('[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label) for label in parsed.hostname.split('.'))


def canonical(scope):
    check(set(scope) == {'origin', 'operator', 'company', 'target', 'digest'})
    for field in ['company', 'target']:
        check(str(UUID(scope[field])) == scope[field])
    check(re.fullmatch(r'[a-f0-9]{64}', scope['digest']))
    check(re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', scope['operator']))
    check(valid_origin(scope['origin']))
    return json.dumps(scope, sort_keys=True, separators=(',', ':'))


def same_destination(original, current):
    # A binding identifies a destination, not an authorization. Only a fresh
    # consent may approve a different instructions revision for that destination.
    return dict(original, digest=current['digest']) == current


def authorized_owner(base, identity):
    owner = base/'owner.json'
    return (base.resolve() == base and not owner.is_symlink() and
            (not owner.exists() or json.loads(owner.read_text()) == {'identity':identity}))


def boards(home):
    # Read only the identity markers of dedicated boards, never tasks or the
    # dashboard process's default board. The directory, not JSON, owns the slug.
    directory = home / 'kanban/boards'
    check(directory.resolve() == directory)
    found = {}
    if directory.is_dir():
        for board in directory.iterdir():
            if board.is_symlink() or board.name == 'default' or not re.fullmatch('[a-z0-9][a-z0-9_-]{0,62}', board.name):
                continue
            marker, database = board/'board.json', board/'kanban.db'
            if not all(p.is_file() and not p.is_symlink() and p.stat().st_nlink == 1 for p in (marker,database)):
                continue
            try:
                info = json.loads(marker.read_text())
            except (ValueError, OSError):
                continue
            if isinstance(info, dict) and not info.get('archived') and info.get('slug') == board.name:
                found[board.name] = str(info.get('name') or board.name)[:100]
    return found


class Ledger:
    def __init__(self, path, clock=time.time, lifetime=3600):
        check(type(lifetime) is int and 60 <= lifetime <= 3600)
        self.lifetime = lifetime
        self.path, self.clock = path, clock
        with self.transaction() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS requests(
                state TEXT PRIMARY KEY, scope TEXT NOT NULL, challenge TEXT NOT NULL,
                expires REAL NOT NULL, code TEXT, choice TEXT)''')
            db.execute('''CREATE TABLE IF NOT EXISTS grants(
                handle TEXT PRIMARY KEY, scope TEXT NOT NULL, choice TEXT NOT NULL,
                company TEXT UNIQUE, profile TEXT UNIQUE, tenant TEXT UNIQUE, expires REAL NOT NULL)''')
            db.execute('''CREATE TABLE IF NOT EXISTS revoked(
                company TEXT PRIMARY KEY, handle TEXT NOT NULL, scope TEXT NOT NULL)''')

    @contextmanager
    def transaction(self):
        db = sqlite3.connect(self.path, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            db.execute('BEGIN IMMEDIATE')
            yield db
            db.commit()
        finally:
            db.close()

    def begin(self, scope, challenge, path=None):
        check(re.fullmatch('[a-f0-9]{64}', challenge))
        if path is not None:
            check(isinstance(path, str) and len(path) <= 512 and
                  re.fullmatch(r'/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]*', path))
        state = secrets.token_urlsafe(32)
        with self.transaction() as db:
            db.execute('DELETE FROM requests WHERE expires <= ?', (self.clock(),))
            check(db.execute('SELECT count(*) FROM requests').fetchone()[0] < 128)
            # Before decision, choice is unused. The decision replaces this path atomically.
            db.execute('INSERT INTO requests VALUES(?,?,?,?,NULL,?)',
                       (digest(state), canonical(scope), challenge, self.clock() + 300, path))
        return state

    def return_path(self, state):
        with self.transaction() as db:
            row = db.execute('SELECT choice FROM requests WHERE state=? AND expires>? AND code IS NULL',
                             (digest(state), self.clock())).fetchone()
            check(row)
            return row['choice']

    def inspect(self, state):
        with self.transaction() as db:
            row = db.execute('SELECT scope FROM requests WHERE state=? AND expires>? AND code IS NULL',
                             (digest(state), self.clock())).fetchone()
            check(row)
            return json.loads(row['scope'])

    def decide(self, state, identity, tenant, profile, create):
        check(identity and isinstance(create, bool))
        check(re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}', tenant))
        check(re.fullmatch('[a-z][a-z0-9_-]{0,62}', profile) and profile not in ('hermes', 'default'))
        choice = json.dumps(dict(identity=identity, tenant=tenant, profile=profile, create=create))
        code = secrets.token_urlsafe(24)
        with self.transaction() as db:
            check(db.execute('''UPDATE requests SET code=?, choice=?, expires=min(expires,?)
                                WHERE state=? AND expires>? AND code IS NULL''',
                             (digest(code), choice, self.clock()+60, digest(state), self.clock())).rowcount)
        return code

    def cancel(self, state, scope):
        with self.transaction() as db:
            check(db.execute('DELETE FROM requests WHERE state=? AND scope=?',
                             (digest(state), canonical(scope))).rowcount)

    def exchange(self, state, scope, code, verifier, previous=None):
        # Burn even a failed attempt, including a collision on a reserved destination.
        with self.transaction() as db:
            row = db.execute('DELETE FROM requests WHERE state=? AND code IS NOT NULL RETURNING *',
                             (digest(state),)).fetchone()
        check(row and row['expires'] > self.clock() and row['scope'] == canonical(scope))
        check(hmac.compare_digest(row['code'], digest(code)) and
              hmac.compare_digest(row['challenge'], digest(verifier)))
        choice = json.loads(row['choice'])
        handle = secrets.token_urlsafe(32)
        with self.transaction() as db:
            if previous is not None:
                old = db.execute('DELETE FROM grants WHERE handle=? AND scope=? RETURNING choice',
                                 (digest(previous), row['scope'])).fetchone()
                check(old and not choice['create'])
                original = json.loads(old['choice'])
                check(all(original[k] == choice[k] for k in ('identity', 'tenant', 'profile')))
            db.execute('DELETE FROM revoked WHERE company=?', (scope['company'],))
            check(db.execute('INSERT OR IGNORE INTO grants VALUES(?,?,?,?,?,?,?)',
                             (digest(handle), row['scope'], row['choice'], scope['company'],
                              choice['profile'], choice['tenant'], self.clock()+self.lifetime)).rowcount)
        return handle

    def recover(self, profile):
        with self.transaction() as db:
            row = db.execute('SELECT scope,choice,expires FROM grants WHERE profile=? AND expires>?',
                             (profile,self.clock())).fetchone()
            if row:
                return json.loads(row['scope']), dict(json.loads(row['choice']), expires=row['expires'])

    def resolve(self, handle, scope):
        with self.transaction() as db:
            row = db.execute('SELECT choice,expires FROM grants WHERE handle=? AND scope=? AND expires>?',
                             (digest(handle), canonical(scope), self.clock())).fetchone()
            check(row)
            return dict(json.loads(row['choice']), expires=row['expires'])

    def revoke(self, handle, scope):
        with self.transaction() as db:
            key = (scope['company'], digest(handle), canonical(scope))
            if db.execute('DELETE FROM grants WHERE company=? AND handle=? AND scope=?', key).rowcount:
                db.execute('INSERT INTO revoked VALUES(?,?,?)', key)
                db.execute('DELETE FROM requests WHERE scope=?', (key[2],))
            else:
                # The worker may have missed a successful response. Never stop a newer grant.
                check(db.execute('SELECT 1 FROM revoked WHERE company=? AND handle=? AND scope=?', key).fetchone())
