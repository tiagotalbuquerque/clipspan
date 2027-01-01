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

    def test_scoped_exchange(self):
        code = self.store.decide(self.state, 'owner', 'finance', 'test-ceo', False)
        grant = self.store.exchange(self.state, self.scope, code, self.verifier)
        self.assertEqual(self.store.resolve(grant, self.scope)['profile'], 'test-ceo')
        with self.assertRaises(PermissionError):
            self.store.exchange(self.state, self.scope, code, self.verifier)
        with self.assertRaises(PermissionError):
            self.store.resolve(grant, dict(self.scope, company=str(uuid4())))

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
