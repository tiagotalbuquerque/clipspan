import os,sys,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'companion'))

class Cards(unittest.TestCase):
    def test_dedicated_board(self):
        with tempfile.TemporaryDirectory() as d, patch.dict(os.environ,dict(HOME=d,HERMES_HOME=d+'/.hermes',HERMES_KANBAN_HOME=d+'/.hermes',HERMES_KANBAN_BOARD='lab'),clear=True):
            from hermes_cli import kanban_db as kb
            from cards import access
            home=Path(d)/'.hermes'; home.mkdir(exist_ok=True)
            self.assertEqual(kb.kanban_home(),home)
            kb.create_board('lab',name='Example')
            def call(op,*args): return access(home,'lab',op,args)
            self.assertEqual(call('list'),[])
            data=dict(title='Test',body='Example',priority=0,status='ready'); key='clipspan:'+'a'*64
            row=call('create',data,key)
            self.assertEqual(row,call('create',data,key))
            self.assertEqual(len(call('list')),1)
            self.assertEqual(call('update',row['id'],dict(title='Changed',status='done'))['status'],'done')
            self.assertEqual(call('list')[0]['title'],'Changed')
            self.assertRaises(PermissionError,access,home,'other','list',[])
            self.assertRaises(PermissionError,call,'update',row['id'],dict(assignee='other'))

if __name__=='__main__':unittest.main()
