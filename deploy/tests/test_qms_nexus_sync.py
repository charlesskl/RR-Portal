import importlib.util
import json
import os
import io
from contextlib import redirect_stdout
from unittest.mock import patch
from pathlib import Path
import sqlite3
import tempfile
import unittest

SPEC = importlib.util.spec_from_file_location('qms_sync', Path(__file__).resolve().parents[1]/'qms_nexus_sync.py')
sync = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sync)
SCHEMA = '''
CREATE TABLE records(id INTEGER PRIMARY KEY,productNo TEXT,qty REAL,updatedAt TEXT,status TEXT);
CREATE TABLE users(username TEXT PRIMARY KEY,password TEXT,role TEXT,enabled INTEGER,perms TEXT,name TEXT,lastLoginAt TEXT);
CREATE TABLE partners(id INTEGER PRIMARY KEY AUTOINCREMENT,type TEXT,name TEXT,createdAt TEXT);
CREATE TABLE defect_library(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,category TEXT,defaultLevel TEXT,keywords TEXT,enabled INTEGER,createdAt TEXT);
CREATE TABLE record_tombstones(id INTEGER PRIMARY KEY,deletedAt TEXT);
CREATE TABLE qa_applications(recordId INTEGER PRIMARY KEY,data TEXT,version INTEGER,createdAt TEXT,updatedAt TEXT,updatedBy TEXT);
CREATE TABLE qa_application_groups(recordId TEXT PRIMARY KEY,data TEXT,version INTEGER,createdAt TEXT,updatedAt TEXT,updatedBy TEXT);
CREATE TABLE qa_field_options(field TEXT,value TEXT,createdAt TEXT,createdBy TEXT,PRIMARY KEY(field,value));
'''


class QMSSyncTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.source, self.target = self.root/'source', self.root/'target'
        for parent in [self.source,self.target]:
            folder = parent/'dg-xingxin'; folder.mkdir(parents=True)
            with sqlite3.connect(folder/'qc.db') as db: db.executescript(SCHEMA)

    def sql(self, root, query, params=()):
        with sqlite3.connect(root/'dg-xingxin/qc.db') as db: return db.execute(query,params).fetchall()

    def plan(self,mode='stage'):
        return sync.stage(self.source,self.target,self.root/'plan',companies=['dg-xingxin'],mode=mode)

    def test_staged_union_preserves_target_and_original_account_hash_and_all_qa_data(self):
        self.sql(self.source,'INSERT INTO records VALUES(1,?,?,?,?)',('source',12.5,'one','pending'))
        self.sql(self.target,'INSERT INTO records VALUES(2,?,?,?,?)',('nexus-new',9,'two','approved'))
        self.sql(self.source,'INSERT INTO users VALUES(?,?,?,?,?,?,?)',('worker','private-hash','manager',1,'{"records":{"e":1}}','姓名','old'))
        self.sql(self.source,'INSERT INTO qa_applications VALUES(1,?,1,?,?,?)',('{"description":"source QA"}','a','b','worker'))
        self.sql(self.source,'INSERT INTO qa_application_groups VALUES(?, ?,1,?,?,?)',('1','{"description":"combined"}','a','b','worker'))
        self.sql(self.source,'INSERT INTO qa_field_options VALUES(?,?,?,?)',('ageGrade','6M+','a','worker'))
        self.sql(self.source,'INSERT INTO record_tombstones VALUES(3,?)',('yesterday',))
        report=self.plan();self.assertTrue(report['safe']);self.assertFalse(report['liveDataWritten']);self.assertFalse(report['readyToPublish'])
        with sqlite3.connect(self.root/'plan/dg-xingxin/candidate.db') as db:
            self.assertEqual(db.execute('select id,qty from records order by id').fetchall(),[(1,12.5),(2,9)])
            self.assertEqual(db.execute('select password,role,perms from users').fetchone(),('private-hash','manager','{"records":{"e":1}}'))
            for table in ['qa_applications','qa_application_groups','qa_field_options','record_tombstones']:
                self.assertEqual(db.execute('select count(*) from '+table).fetchone()[0],1)
        self.assertEqual(self.sql(self.target,'SELECT id FROM records'),[(2,)])
        self.assertEqual(self.sql(self.source,'SELECT id FROM records'),[(1,)])
        self.assertNotIn('private-hash',(self.root/'plan/report.json').read_text())
        self.assertEqual((self.root/'plan').stat().st_mode&0o777,0o700)
        self.assertEqual((self.root/'plan/dg-xingxin/source.db').stat().st_mode&0o777,0o600)

    def test_same_record_id_different_content_blocks_all_candidate_generation(self):
        for root,name in [(self.source,'old'),(self.target,'nexus-edit')]:
            self.sql(root,'INSERT INTO records VALUES(1,?,1,?,?)',(name,'stamp','pending'))
        report=self.plan();self.assertFalse(report['safe']);self.assertFalse((self.root/'plan/dg-xingxin/candidate.db').exists())
        self.assertIn('content_conflict',{i['type'] for i in report['companies']['dg-xingxin']['issues']})

    def test_same_username_different_password_or_permissions_never_overwrites(self):
        for root,pw,role in [(self.source,'old-hash','admin'),(self.target,'nexus-hash','manager')]:
            self.sql(root,'INSERT INTO users VALUES(?,?,?,?,?,?,?)',('same',pw,role,1,'{}','person',None))
        self.assertFalse(self.plan()['safe'])
        self.assertEqual(self.sql(self.target,'SELECT password,role FROM users'),[('nexus-hash','manager')])

    def test_target_tombstones_prevent_resurrection_and_source_deletion_does_not_delete_target(self):
        self.sql(self.source,'INSERT INTO records VALUES(1,?,1,?,?)',('old','a','pending'))
        self.sql(self.target,'INSERT INTO record_tombstones VALUES(1,?)',('b',))
        self.sql(self.target,'INSERT INTO records VALUES(2,?,1,?,?)',('new','a','pending'))
        self.sql(self.source,'INSERT INTO record_tombstones VALUES(2,?)',('b',))
        r=self.plan();self.assertFalse(r['safe'])
        self.assertEqual(sum(i['type']=='deletion_conflict' for i in r['companies']['dg-xingxin']['issues']),2)

    def test_partner_and_defect_natural_keys_deduplicate_and_new_ids_do_not_collide(self):
        for root,i in [(self.source,1),(self.target,8)]:
            self.sql(root,'INSERT INTO partners VALUES(?,?,?,?)',(i,'supplier','same','old'))
            self.sql(root,'INSERT INTO defect_library VALUES(?,?,?,?,?,?,?)',(i,'same','appearance','MIN','[]',1,'old'))
        self.sql(self.source,'INSERT INTO partners VALUES(2,?,?,?)',('customer','new','now'))
        self.sql(self.source,'INSERT INTO defect_library VALUES(2,?,?,?,?,?,?)',('new','appearance','MIN','[]',1,'now'))
        self.assertTrue(self.plan()['safe'])
        with sqlite3.connect(self.root/'plan/dg-xingxin/candidate.db') as db:
            self.assertEqual(db.execute('SELECT id,name FROM partners ORDER BY id').fetchall(),[(8,'same'),(9,'new')])
            self.assertEqual(db.execute('SELECT count(*) FROM defect_library').fetchone()[0],2)

    def test_timestamps_alone_do_not_overwrite_current_target_versions(self):
        for root,stamp in [(self.source,'old'),(self.target,'latest')]:
            self.sql(root,'INSERT INTO records VALUES(1,?,1,?,?)',('same',stamp,'approved'))
        self.assertTrue(self.plan()['safe'])
        with sqlite3.connect(self.root/'plan/dg-xingxin/candidate.db') as db:
            self.assertEqual(db.execute('SELECT updatedAt FROM records').fetchone()[0],'latest')

    def test_missing_target_database_is_reported_without_creating_runtime_database(self):
        (self.target/'dg-xingxin/qc.db').unlink()
        r=self.plan();self.assertFalse(r['safe']);self.assertFalse((self.target/'dg-xingxin/qc.db').exists())

    def test_unknown_or_incompatible_schema_blocks_instead_of_dropping_data(self):
        self.sql(self.source,'CREATE TABLE custom_private_data(id INTEGER)')
        self.sql(self.target,'ALTER TABLE records ADD COLUMN custom TEXT')
        r=self.plan();self.assertFalse(r['safe'])
        types={i['type'] for i in r['companies']['dg-xingxin']['issues']}
        self.assertIn('unsupported_table',types);self.assertIn('schema_mismatch',types)

    def test_invalid_qa_reference_blocks_silent_orphan_import(self):
        self.sql(self.source,'INSERT INTO qa_application_groups VALUES(?, ?,1,?,?,?)',('1,2','{}','a','b','worker'))
        self.assertFalse(self.plan()['safe'])

    def test_backup_includes_committed_wal_and_check_never_creates_candidate(self):
        db=sqlite3.connect(self.source/'dg-xingxin/qc.db')
        self.addCleanup(db.close);db.execute('PRAGMA journal_mode=WAL')
        db.execute('INSERT INTO records VALUES(1,?,1,?,?)',('wal','now','pending'));db.commit()
        r=self.plan('check');self.assertTrue(r['safe']);self.assertFalse((self.root/'plan/dg-xingxin/candidate.db').exists())
        with sqlite3.connect(self.root/'plan/dg-xingxin/source.db') as copy:self.assertEqual(copy.execute('select count(*) from records').fetchone()[0],1)

    def test_overlapping_output_existing_output_and_company_symlink_are_rejected(self):
        with self.assertRaises(ValueError):sync.stage(self.source,self.target,self.source/'backup',companies=['dg-xingxin'])
        (self.root/'exists').mkdir()
        with self.assertRaises(FileExistsError):sync.stage(self.source,self.target,self.root/'exists',companies=['dg-xingxin'])
        p=self.source/'dg-xingxin/qc.db';p.unlink();p.symlink_to(self.target/'dg-xingxin/qc.db')
        with self.assertRaises(ValueError):self.plan()

    def test_blank_optional_defect_category_remains_valid(self):
        self.sql(self.source,'INSERT INTO defect_library VALUES(1,?,?,?,?,?,?)',('valid','', 'MIN','[]',1,'old'))
        self.assertTrue(self.plan()['safe'])

    def test_cli_summary_does_not_print_credentials_or_account_or_business_fields(self):
        self.sql(self.source,'INSERT INTO users VALUES(?,?,?,?,?,?,?)',('private-user','private-hash','admin',1,'{}','private-name',None))
        self.sql(self.source,'INSERT INTO records VALUES(1,?,1,?,?)',('private-product','now','pending'))
        output=io.StringIO()
        with patch('sys.argv',['qms','--source',str(self.source),'--target',str(self.target),'--output',str(self.root/'report')]), redirect_stdout(output):
            sync.main()
        data=json.loads(output.getvalue())
        self.assertFalse(data['liveDataWritten'])
        for private in ['private-user','private-hash','private-name','private-product']:
            self.assertNotIn(private,output.getvalue())

    def test_docker_mount_resolution_is_scoped_and_does_not_need_secrets(self):
        c={'Config':{'Env':['UNRELATED_SECRET=do-not-use','DATA_PATH=/app/data']},
           'Mounts':[{'Destination':'/app','Source':str(self.source)}, {'Destination':'/app/data','Source':str(self.target)}]}
        self.assertEqual(sync.data_root(c),self.target.resolve())
        with self.assertRaises(ValueError):sync.data_root({'Mounts':[]})


if __name__=='__main__':unittest.main()
