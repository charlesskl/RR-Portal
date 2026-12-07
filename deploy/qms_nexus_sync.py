#!/usr/bin/env python3
"""Audit or stage a QMS-only merge; never write either running database directory."""
import argparse
from contextlib import closing
import datetime
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys

COMPANIES = ('dg-xingxin', 'dg-huadeng-a', 'dg-huadeng-b', 'dg-huajia',
             'hy-huakang-a', 'hy-huakang-b', 'hy-huakang-c', 'hy-huakang-d',
             'hy-huadeng', 'hy-huaxing', 'sy-huadeng', 'sy-xingxin', 'xs-huadeng')
KEYS = {'records': ('id',), 'users': ('username',), 'partners': ('type', 'name'),
        'defect_library': ('name', 'category'), 'record_tombstones': ('id',),
        'qa_applications': ('recordId',), 'qa_application_groups': ('recordId',),
        'qa_field_options': ('field', 'value')}
# These lists have private surrogate IDs and no foreign references from QMS records.
RENUMBER = {'partners', 'defect_library'}
IGNORED_TIMES = {'createdAt', 'updatedAt', 'lastLoginAt', 'deletedAt'}


def readonly(path):
    path = Path(path).resolve(strict=True)
    db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=15)
    db.row_factory = sqlite3.Row
    return db


def verify(db):
    if db.execute('PRAGMA quick_check').fetchall()[0][0] != 'ok':
        raise ValueError('数据库完整性检查未通过')


def tables(db):
    return {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")}


def columns(db, table):
    return [r[1] for r in db.execute('PRAGMA table_info("' + table + '")')]


def rows(db, table):
    return [dict(r) for r in db.execute('SELECT * FROM "' + table + '"')]


def key(row, fields):
    return tuple(row.get(k) for k in fields)


def content(row, table):
    skip = IGNORED_TIMES | ({'id'} if table in RENUMBER else set())
    return {k: v for k, v in row.items() if k not in skip}


def fingerprint(db):
    payload = {}
    for table in sorted(tables(db)):
        if table not in KEYS:
            raise ValueError('发现未支持的数据表，停止核对')
        payload[table] = sorted((json.dumps(r, sort_keys=True, ensure_ascii=False) for r in rows(db, table)))
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def compare(source, target):
    verify(source)
    verify(target)
    src_tables, dst_tables = tables(source), tables(target)
    unknown = (src_tables | dst_tables) - set(KEYS)
    issues = [{'type': 'unsupported_table', 'tables': sorted(unknown)}] if unknown else []
    additions, counts = {}, {}
    live_src = {r['id'] for r in rows(source, 'records')} if 'records' in src_tables else set()
    live_dst = {r['id'] for r in rows(target, 'records')} if 'records' in dst_tables else set()
    tomb_src = {r['id'] for r in rows(source, 'record_tombstones')} if 'record_tombstones' in src_tables else set()
    tomb_dst = {r['id'] for r in rows(target, 'record_tombstones')} if 'record_tombstones' in dst_tables else set()
    for table, fields in KEYS.items():
        src = rows(source, table) if table in src_tables else []
        dst = rows(target, table) if table in dst_tables else []
        counts[table] = {'source': len(src), 'target': len(dst), 'identical': 0, 'missing': 0, 'conflicts': 0}
        if table in src_tables and table in dst_tables and set(columns(source, table)) != set(columns(target, table)):
            issues.append({'type': 'schema_mismatch', 'table': table})
            continue
        if src and table not in dst_tables:
            issues.append({'type': 'missing_target_table', 'table': table})
            continue
        if not src:
            continue
        old = {key(row, fields): row for row in dst}
        seen = set()
        additions[table] = []
        for row in src:
            ident = key(row, fields)
            invalid = any(v is None or (v == '' and not (table == 'defect_library' and field == 'category')) for field,v in zip(fields,ident))
            if invalid or ident in seen:
                issues.append({'type': 'invalid_or_duplicate_key', 'table': table})
                counts[table]['conflicts'] += 1
                continue
            seen.add(ident)
            collision = ((table == 'records' and (row['id'] in tomb_dst or row['id'] in tomb_src)) or
                         (table == 'record_tombstones' and (row['id'] in live_dst or row['id'] in live_src)))
            if collision:
                counts[table]['conflicts'] += 1
                issues.append({'type': 'deletion_conflict', 'table': table, 'key': ident})
            elif ident not in old:
                counts[table]['missing'] += 1
                additions[table].append(row)
            elif content(row, table) == content(old[ident], table):
                counts[table]['identical'] += 1
            else:
                counts[table]['conflicts'] += 1
                issues.append({'type': 'content_conflict', 'table': table, 'key': ident})
        if len(old) != len(dst):
            issues.append({'type': 'duplicate_target_key', 'table': table})
        if table in {'qa_applications', 'qa_application_groups'}:
            for row in src:
                ids = str(row['recordId']).split(',')
                if any(not value.isdigit() or int(value) not in live_src for value in ids):
                    issues.append({'type': 'invalid_qa_reference', 'table': table, 'key': str(row['recordId'])})
    return {'tables': counts, 'issues': issues, 'safe': not issues}, additions


def snapshot(path, output):
    with closing(readonly(path)) as src, closing(sqlite3.connect(output)) as dst:
        src.backup(dst)
        verify(dst)
    os.chmod(output, 0o600)


def stage(source_root, target_root, output, companies=COMPANIES, mode='check'):
    source_root, target_root = Path(source_root).resolve(strict=True), Path(target_root).resolve(strict=True)
    output = Path(output).resolve()
    if source_root == target_root or source_root in target_root.parents or target_root in source_root.parents or any(output == root or root in output.parents or output in root.parents for root in [source_root, target_root]):
        raise ValueError('核对输出目录必须独立于源库和目标库')
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    os.chmod(output, 0o700)
    report = {'version': 1, 'mode': mode, 'createdAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
              'liveDataWritten': False, 'readyToPublish': False, 'companies': {}}
    plans = {}
    # Take a consistent SQLite snapshot for each company, including committed WAL data.
    for company in companies:
        if company not in COMPANIES:
            raise ValueError('不支持的厂区')
        source_path, target_path = source_root/company/'qc.db', target_root/company/'qc.db'
        if (source_root/company).is_symlink() or (target_root/company).is_symlink() or source_path.is_symlink() or target_path.is_symlink():
            raise ValueError('数据库不能通过符号链接指向其他厂区')
        if not source_path.is_file() or not target_path.is_file():
            report['companies'][company] = {'safe': False, 'issues': [{'type': 'missing_database', 'sourceExists': source_path.is_file(), 'targetExists': target_path.is_file()}]}
            continue
        folder = output/company
        folder.mkdir(mode=0o700)
        snapshot(source_path, folder/'source.db')
        snapshot(target_path, folder/'target-before.db')
        with closing(readonly(folder/'source.db')) as source, closing(readonly(folder/'target-before.db')) as target:
            result, additions = compare(source, target)
            result['sourceDigest'] = fingerprint(source) if not (tables(source)-set(KEYS)) else None
            result['targetDigest'] = fingerprint(target) if not (tables(target)-set(KEYS)) else None
            report['companies'][company] = result
            plans[company] = additions
    report['safe'] = all(r['safe'] for r in report['companies'].values()) and len(report['companies']) == len(companies)
    if mode == 'stage' and report['safe']:
        for company in companies:
            folder = output/company
            snapshot(folder/'target-before.db', folder/'candidate.db')
            with closing(sqlite3.connect(folder/'candidate.db')) as candidate:
                with candidate:
                    for table, additions in plans[company].items():
                        for row in additions:
                            row = {k: v for k, v in row.items() if not (table in RENUMBER and k == 'id')}
                            fields = list(row)
                            candidate.execute('INSERT INTO "' + table + '" (' + ','.join('"'+n+'"' for n in fields) + ') VALUES (' + ','.join('?' for _ in fields) + ')', [row[n] for n in fields])
                verify(candidate)
        report['candidatePrepared'] = True
    report_path = output/'report.json'
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n')
    os.chmod(report_path, 0o600)
    return report


def inspect_container(name):
    data = subprocess.check_output(['docker', 'inspect', name], timeout=20, stderr=subprocess.DEVNULL)
    entries = json.loads(data)
    if len(entries) != 1 or entries[0]['Name'] != '/'+name:
        raise ValueError('容器身份不匹配')
    return entries[0]


def mapped_path(container, destination):
    candidates = []
    for mount in container.get('Mounts', []):
        dest = Path(mount['Destination'])
        if Path(destination) == dest or dest in Path(destination).parents:
            candidates.append((len(dest.parts), Path(mount['Source'])/Path(destination).relative_to(dest)))
    if not candidates:
        raise ValueError('容器数据路径没有持久化挂载，停止操作')
    return max(candidates, key=lambda v: v[0])[1].resolve(strict=True)


def data_root(container):
    env = dict(v.split('=', 1) for v in container.get('Config', {}).get('Env', []) if '=' in v)
    return mapped_path(container, env.get('DATA_PATH', '/app/data'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mode', choices=['check', 'stage'], default='check')
    parser.add_argument('--docker', action='store_true')
    parser.add_argument('--source')
    parser.add_argument('--target')
    parser.add_argument('--output', required=True)
    args = parser.parse_args()
    if args.docker:
        source = data_root(inspect_container('rr-portal-qc-1'))
        target = data_root(inspect_container('rr-nexus-check-qc'))
    elif args.source and args.target:
        source, target = args.source, args.target
    else:
        parser.error('请选择固定Docker来源或提供源库和目标库目录')
    report = stage(source, target, args.output, mode=args.mode)
    if args.docker:
        try:
            config = mapped_path(inspect_container('rr-nexus-pilot'), '/data/replica-logins.json')
            bindings = json.loads(config.read_text())
            configured = [c for c in COMPANIES if isinstance(bindings.get('qc:'+c), list)
                          and len(bindings['qc:'+c]) == 2 and all(isinstance(v,str) and v for v in bindings['qc:'+c])]
            report['accountBindings'] = {'configured': configured, 'missing': [c for c in COMPANIES if c not in configured], 'credentialsTested': False}
        except Exception:
            report['accountBindings'] = {'status': 'unavailable', 'credentialsTested': False}
        (Path(args.output)/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
    # No account names, password hashes, business fields or sessions enter workflow logs.
    summary = {'mode': args.mode, 'safe': report['safe'], 'liveDataWritten': False,
               'reportPath': str(Path(args.output)/'report.json'),
               'accountBindings': report.get('accountBindings'),
               'companies': {c: {'safe': r['safe'], 'tables': r.get('tables', {}), 'issueTypes': sorted({i['type'] for i in r['issues']})} for c,r in report['companies'].items()}}
    print(json.dumps(summary, ensure_ascii=False))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        # Database errors can contain business or credential values; keep details on the host.
        print(json.dumps({'ok': False, 'errorType': type(error).__name__, 'liveDataWritten': False}), file=sys.stderr)
        sys.exit(1)
