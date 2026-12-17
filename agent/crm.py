"""Build local snapshots and serve one bounded, read-only tool invocation."""
import json
import re
import sqlite3
import sys
import tempfile
from pathlib import Path

DEMO = {
    "Account": [{"Id": "A01", "Name": "澄海物流"}, {"Id": "A02", "Name": "云港科技"}],
    "Case": [
        {"Id": "C101", "AccountId": "A01", "Subject": "仓库网关断连", "Priority": "High", "Status": "New"},
        {"Id": "C102", "AccountId": "A01", "Subject": "补开发票", "Priority": "Low", "Status": "Working"},
        {"Id": "C103", "AccountId": "A02", "Subject": "重置登录密码", "Priority": "High", "Status": "Closed"}],
    "Knowledge__kav": [{"Id": "K11", "Title": "网关故障升级", "FAQ_Answer__c": "高优先级网关断连超过 30 分钟，转二线网络组。"}],
    "VoiceCallTranscript__c": [{"Id": "V17", "Body__c": "澄海物流反馈工单 C101，仓库网关已断连 45 分钟，重启无效。"}]
}


def quote(name):
    if not re.fullmatch(r'[A-Za-z_][A-Za-z_0-9]*', name):
        raise ValueError(name)
    return '"' + name + '"'


def build(path, tables):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        target = Path(tmp) / 'snapshot.sqlite'
        db = sqlite3.connect(target)
        try:
            db.execute('CREATE VIRTUAL TABLE docs USING fts5(source UNINDEXED, id UNINDEXED, body)')
            for name, rows in tables.items():
                if not rows:
                    continue
                fields = list(dict.fromkeys(k for row in rows for k in row if k != 'attributes'))
                columns = ','.join(quote(k) for k in fields)
                db.execute(f'CREATE TABLE {quote(name)} ({columns})')
                marks = ','.join('?' for _ in fields)
                db.executemany(f'INSERT INTO {quote(name)} VALUES ({marks})',
                               ([row.get(k) for k in fields] for row in rows))
                if name in ('Knowledge__kav', 'VoiceCallTranscript__c'):
                    for row in rows:
                        text = ' '.join(str(row[k]) for k in ('Title','Summary','FAQ_Answer__c','Body__c') if row.get(k))
                        db.execute('INSERT INTO docs VALUES (?,?,?)', (name, row['Id'], text))
            if not schema(db):
                raise ValueError('Empty snapshot')
            db.commit()
        finally:
            db.close()
        target.replace(path)


def schema(db):
    names = db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'docs*' AND name NOT GLOB 'sqlite_*'")
    return {name: [r[1] for r in db.execute(f'PRAGMA table_info({quote(name)})')] for name, in names}


def run(path, tool, value):
    db = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    db.row_factory = sqlite3.Row
    try:
        db.execute('PRAGMA query_only=ON')
        if tool == 'inspect_schema':
            return schema(db)
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 2_000_000)
        budget = iter(range(5000))
        db.set_progress_handler(lambda: next(budget, None) is None, 1000)
        if tool == 'search_docs':
            phrase = '"' + value.replace('"', '""') + '"'
            cur = db.execute("""SELECT source,id,snippet(docs,2,'','','…',48) AS excerpt
                FROM docs WHERE docs MATCH ? ORDER BY rank LIMIT 10""", (phrase,))
            hits = list(cur)
            if not hits:
                hits = db.execute("""SELECT source,id,substr(body,max(1,instr(body,?)-120),400) AS excerpt
                    FROM docs WHERE instr(body,?)>0 LIMIT 10""", (value, value))
            return [dict(r) for r in hits]
        if tool != 'query_sql' or not re.match(r'(?i)^\s*(select|with)\b', value):
            raise ValueError('Only SELECT queries are supported')
        allowed = {sqlite3.SQLITE_SELECT, sqlite3.SQLITE_READ, sqlite3.SQLITE_FUNCTION}
        db.set_authorizer(lambda op,a,b,c,d: sqlite3.SQLITE_OK if op in allowed and b != 'load_extension' else sqlite3.SQLITE_DENY)
        rows = db.execute(value).fetchmany(51)
        return dict(rows=[dict(r) for r in rows[:50]], truncated=len(rows)>50)
    finally:
        db.close()


if __name__ == '__main__':
    path, action = Path(sys.argv[1]), sys.argv[2]
    if action == 'build':
        build(path, json.loads(Path(sys.argv[3]).read_text()) if len(sys.argv)>3 else DEMO)
    else:
        try:
            print(json.dumps(run(path, action, sys.stdin.read()), ensure_ascii=False))
        except (ValueError, sqlite3.Error, TypeError) as e:
            print(json.dumps({'error': str(e)}))
