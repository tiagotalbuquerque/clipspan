import hashlib
import secrets
import sys
import tempfile
import unittest
from pathlib import Path
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'companion' / 'dashboard'))


class ConsentTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.assertTrue((Path(sys.path[0]) / 'consent.py').is_file(), 'missing host consent ledger')
        from consent import Ledger
        self.db = Path(self.tmp.name) / 'consent.db'
        self.store = Ledger(self.db)
        self.scope = dict(operator='test-admin', company=str(uuid4()), target=str(uuid4()),
                          origin='https://board.example.org', digest='e' * 64)
        self.verifier = secrets.token_hex(32)
        self.state = self.store.begin(self.scope, hashlib.sha256(self.verifier.encode()).hexdigest())

    def test_discovery_only_returns_live_company_boards(self):
        import json, plugin_api as panel
        panel.root = Path(self.tmp.name)
        company = self.scope['company']
        for slug in ('finance', 'archived', 'default', 'foreign'):
            owner = str(uuid4()) if slug == 'foreign' else company
            board = panel.root/'organizations'/owner/'.hermes/kanban/boards'/slug
            board.mkdir(parents=True)
            (board/'board.json').write_text(json.dumps(dict(slug=slug,name='Team', archived=slug=='archived')))
            (board/'kanban.db').touch()
        self.assertEqual(set(panel.groups(self.scope,'owner')), {'finance','org-'+company})
        base = panel.root/'organizations'/company
        (base/'owner.json').write_text(json.dumps({'identity':'owner'}))
        self.assertEqual(panel.groups(self.scope,'someone-else'),{})
        self.assertEqual(panel.eligible(self.scope,'someone-else'),[])

    def test_tab_return_is_pinned_and_consumed(self):
        challenge = hashlib.sha256(self.verifier.encode()).hexdigest()
        for path in ['//evil', '/\\evil', '/%2fhost', '/a/../api', '/a?next=x', 'https://evil', '/a#x']:
            with self.assertRaises(PermissionError):
                self.store.begin(self.scope, challenge, path)
        state = self.store.begin(self.scope, challenge, '/org/plugins/clipspan')
        self.assertEqual(self.store.return_path(state), '/org/plugins/clipspan')
        code = self.store.decide(state, 'owner', 'finance', 'test-ceo', False)
        with self.assertRaises(PermissionError):
            self.store.return_path(state)
        self.store.exchange(state, self.scope, code, self.verifier)

    def test_wrong_scope_burns_code_and_revocation_cancels_pending_renewal(self):
        challenge = hashlib.sha256(self.verifier.encode()).hexdigest()
        for key, value in [('operator','other'),('origin','https://other.example.org'),
                           ('company',str(uuid4())),('target',str(uuid4())),('digest','a'*64)]:
            state = self.store.begin(self.scope, challenge)
            code = self.store.decide(state,'owner','finance','test-ceo',False)
            for scope in (dict(self.scope, **{key:value}), self.scope):
                with self.assertRaises(PermissionError):
                    self.store.exchange(state,scope,code,self.verifier)
        code = self.store.decide(self.state,'owner','finance','test-ceo',False)
        grant = self.store.exchange(self.state,self.scope,code,self.verifier)
        state = self.store.begin(self.scope,challenge)
        code = self.store.decide(state,'owner','finance','test-ceo',False)
        self.store.revoke(grant,self.scope)
        with self.assertRaises(PermissionError):
            self.store.exchange(state,self.scope,code,self.verifier)

    def test_recovery_requires_live_authorization(self):
        from consent import Ledger
        code = self.store.decide(self.state,'owner','finance','test-ceo',False)
        handle = self.store.exchange(self.state,self.scope,code,self.verifier)
        self.assertTrue(hasattr(self.store,'recover'))
        self.assertEqual(Ledger(self.db).recover('test-ceo')[0],self.scope)
        self.assertIsNone(Ledger(self.db,lambda:10**12).recover('test-ceo'))
        self.store.revoke(handle,self.scope)
        self.assertIsNone(self.store.recover('test-ceo'))

    def test_scoped_exchange(self):
        code = self.store.decide(self.state, 'owner', 'finance', 'test-ceo', False)
        grant = self.store.exchange(self.state, self.scope, code, self.verifier)
        self.assertEqual(self.store.resolve(grant, self.scope)['profile'], 'test-ceo')
        with self.assertRaises(PermissionError):
            self.store.exchange(self.state, self.scope, code, self.verifier)
        with self.assertRaises(PermissionError):
            self.store.resolve(grant, dict(self.scope, company=str(uuid4())))

    def test_revocation_retry_and_explicit_new_revision(self):
        from consent import same_destination
        revised = dict(self.scope, digest='f'*64)
        self.assertTrue(same_destination(self.scope, revised))
        for key, value in [('operator','other'),('origin','https://other.example.org'),
                           ('company',str(uuid4())),('target',str(uuid4()))]:
            self.assertFalse(same_destination(self.scope, dict(revised, **{key:value})))
        code = self.store.decide(self.state,'owner','finance','test-ceo',False)
        grant = self.store.exchange(self.state,self.scope,code,self.verifier)
        with self.assertRaises(PermissionError):
            self.store.resolve(grant,revised)
        self.store.revoke(grant,self.scope)
        self.store.revoke(grant,self.scope)
        state = self.store.begin(revised,hashlib.sha256(self.verifier.encode()).hexdigest())
        code = self.store.decide(state,'owner','finance','test-ceo',False)
        new = self.store.exchange(state,revised,code,self.verifier)
        with self.assertRaises(PermissionError):
            self.store.revoke(grant,self.scope)
        self.assertEqual(self.store.resolve(new,revised)['profile'],'test-ceo')

    def test_restart_renewal_and_revoke(self):
        from consent import Ledger
        code = self.store.decide(self.state, 'owner', 'finance', 'test-ceo', False)
        grant = self.store.exchange(self.state, self.scope, code, self.verifier)
        store = Ledger(self.db)
        self.assertEqual(store.resolve(grant, self.scope)['tenant'], 'finance')
        verifier = secrets.token_hex(32)
        for identity in ('different-owner', 'owner'):
            state = store.begin(self.scope, hashlib.sha256(verifier.encode()).hexdigest())
            code = store.decide(state, identity, 'finance', 'test-ceo', False)
            if identity == 'different-owner':
                with self.assertRaises(PermissionError):
                    store.exchange(state, self.scope, code, verifier, grant)
            else:
                current = store.exchange(state, self.scope, code, verifier, grant)
        with self.assertRaises(PermissionError):
            store.resolve(grant, self.scope)
        store.revoke(current, self.scope)
        with self.assertRaises(PermissionError):
            self.store.resolve(current, self.scope)

    def test_code_expiration_and_failed_pkce(self):
        from consent import Ledger
        import time
        code = self.store.decide(self.state, 'owner', 'finance', 'test-ceo', False)
        with self.assertRaises(PermissionError):
            Ledger(self.db, lambda: time.time()+61).exchange(self.state, self.scope, code, self.verifier)
        state = self.store.begin(self.scope, hashlib.sha256(self.verifier.encode()).hexdigest())
        code = self.store.decide(state, 'owner', 'finance', 'test-ceo', False)
        for verifier in ('wrong', self.verifier):
            with self.assertRaises(PermissionError):
                self.store.exchange(state, self.scope, code, verifier)


if __name__ == '__main__':
    unittest.main()
