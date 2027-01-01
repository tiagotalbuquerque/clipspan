"""Fixed board only, inside the paired profile process. Never use the host board."""
import os
import re
from contextlib import closing
from dashboard.consent import boards, check


def access(home, tenant, op, args):
    from hermes_cli import kanban_db as kb, kanban_db_connect as kbc
    check(kb.kanban_home() == home and os.environ.get('HERMES_KANBAN_BOARD') == tenant
          and not os.environ.get('HERMES_KANBAN_DB') and tenant in boards(home)
          and kb.board_dir(tenant) == home/'kanban/boards'/tenant)
    def row(t):
        check(t and t.tenant == tenant)
        return {k:getattr(t,k) for k in ('id','tenant','title','body','status','priority','assignee')}
    with closing(kbc.connect(board=tenant)) as conn:
        if op == 'list':
            check(not args)
            return [row(t) for t in kb.list_tasks(conn,tenant=tenant)]
        check(op in ('create','update') and len(args)==2)
        fields = args[0] if op=='create' else args[1]
        check(isinstance(fields,dict) and fields and set(fields)<= {'title','body','status','priority'})
        check('status' not in fields or fields['status'] in ('triage','ready','blocked','review','done'))
        check('title' not in fields or isinstance(fields['title'],str) and fields['title'].strip())
        check('body' not in fields or isinstance(fields['body'],str))
        check('priority' not in fields or type(fields['priority']) is int)
        if op=='create':
            check(re.fullmatch('clipspan:[0-9a-f]{64}',args[1]))
            task = kb.create_task(conn,board=tenant,tenant=tenant,created_by='clipspan',idempotency_key=args[1],
                                  triage=fields['status']=='triage',title=fields['title'],body=fields['body'],priority=fields['priority'])
        else:
            task = args[0]
        before = row(kb.get_task(conn,task))
        check(not before['assignee'] and before['status'] not in ('running','archived'))
        patch = {k:v for k,v in fields.items() if v!=before[k]}
        if patch:
            from plugins.kanban.dashboard.plugin_api import update_task, UpdateTaskBody
            # Route unsupported direct edges through the native, dependency-gated
            # ready action. Only unassigned cards on the dedicated board qualify.
            target = patch.get('status')
            via_ready = {'blocked': ('triage','review','done'),
                         'review': ('triage','blocked','done','todo'),
                         'done': ('triage','todo')}
            if before['status'] in via_ready.get(target, ()):
                update_task(task,UpdateTaskBody(status='ready'),board=tenant)
                current = row(kb.get_task(conn,task))
                check(current == dict(before,status='ready'))
            if target in ('done','review'):
                summary = 'Estado espelhado do Paperclip pelo Clipspan.'
                transition = kb.complete_task if patch.pop('status')=='done' else kb.request_review
                check(transition(conn,task,summary=summary))
            if patch:
                update_task(task,UpdateTaskBody(**patch),board=tenant)
        result = row(kb.get_task(conn,task))
        check(all(result[k]==v for k,v in fields.items()))
        return result
