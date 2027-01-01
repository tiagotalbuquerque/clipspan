"""Run only in a disposable HOME; synthetic credentials, no external network."""
import sys, os, json, tempfile, time, base64, unittest, socket, asyncio, io
from types import SimpleNamespace
from contextlib import redirect_stdout
from pathlib import Path
from uuid import uuid4
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'companion/dashboard'))
from consent import Ledger, digest

class Login(unittest.TestCase):
    def test_scoped_login(self):
        import provider as p
        with tempfile.TemporaryDirectory() as d, patch.object(socket.socket,'connect',side_effect=AssertionError('network')):
            root=Path(d); company=str(uuid4()); profile='lab-test'; identity=digest(json.dumps(['fixture','lab','owner']))
            scope=dict(company=company,operator='admin',target=str(uuid4()),digest='e'*64,origin='https://lab.example.org')
            db=Ledger(root/'consent.db'); v='v'*64; s=db.begin(scope,digest(v))
            code=db.decide(s,identity,'lab',profile,True); h=db.exchange(s,scope,code,v)
            base=root/'organizations'/company; home=base/'.hermes/profiles'/profile; home.mkdir(parents=True,mode=0o700)
            (base/'owner.json').write_text(json.dumps(dict(identity=identity)))
            (base/'binding.json').write_text(json.dumps(dict(scope=scope,identity=identity,profile=profile,tenant='lab')))
            (root/'origins.json').write_text(json.dumps(dict(board=scope['origin'],model=None,hermes='https://auth.example.org')))
            with patch.dict(os.environ,dict(HOME=str(base),HERMES_HOME=str(home)),clear=True):
                self.assertRaises(PermissionError,p.destination,root,profile,'b'*64)
                dest=p.destination(root,profile,identity)
                def tokens(exp):
                    payload=base64.urlsafe_b64encode(json.dumps(dict(sub='lab',exp=exp,iss='https://auth.openai.com')).encode()).decode().rstrip('=')
                    return dict(access_token='fixture.'+payload+'.fixture',refresh_token='fake')
                self.assertRaises(PermissionError,p.commit,root,dest,tokens(1))
                self.assertFalse((home/'auth.json').exists())
                from hermes_cli import auth_codex as native
                import plugin_api as panel
                panel.root=root
                request=SimpleNamespace(method='GET',headers={'host':'auth.example.org'},
                    state=SimpleNamespace(session=SimpleNamespace(user_id='owner',provider='fixture',issuer='lab')),
                    app=SimpleNamespace(state=SimpleNamespace(auth_required=True)))
                async def check_form():
                    result=await panel.authorize_provider(request,profile)
                    self.assertIn(b'Entrar no provedor',result.body)
                    request.method='POST'
                    with self.assertRaises(panel.HTTPException) as err:
                        await panel.authorize_provider(request,profile)
                    self.assertEqual(err.exception.status_code,403)
                asyncio.run(check_form())
                self.assertFalse((home/'auth.json').exists())
                with (patch.object(sys,'argv',['provider.py',identity,dest[2]]),
                      patch.object(native,'_codex_request_device_code',return_value=dict(user_code='LAB-TEST',device_auth_id='lab',interval=5)),
                      patch.object(native,'_codex_poll_authorization_code',side_effect=PermissionError),
                      patch.object(native,'_codex_exchange_authorization_code',return_value=tokens(int(time.time())+7200)),
                      redirect_stdout(io.StringIO()) as out):
                    self.assertRaises(PermissionError,p.login)
                    self.assertFalse((home/'auth.json').exists())
                    with patch.object(native,'_codex_poll_authorization_code',return_value={}):
                        p.login()
                    self.assertNotIn('fixture.',out.getvalue())
                self.assertFalse((base/'.hermes/auth.json').exists())
                self.assertTrue(p.ready(home))
                self.assertRaises(PermissionError,p.commit,root,dest,tokens(1))
                db.revoke(h,scope)
                self.assertRaises(PermissionError,p.ready,home)
                p.remove(home)
                self.assertFalse((home/'auth.json').exists())

if __name__=='__main__': unittest.main()
