"""Small-batch acceptance and failed-import regressions, synthetic data only."""
import io
import json
import sys
from pathlib import Path

import openpyxl
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import app as service
import build_db


def source(names=('91001',), with_po=True, po='4500000001'):
    book = openpyxl.Workbook()
    book.remove(book.active)
    for name in names:
        ws = book.create_sheet(name)
        if with_po:
            ws['B6'] = f'PO NO:{po}'
            ws['A7'], ws['D7'], ws['E7'] = 'TEST12345', 10, 'PCS'
            ws['G7'], ws['I7'] = 2, 20
    data = io.BytesIO()
    book.save(data)
    book.close()
    return data.getvalue()


@pytest.mark.parametrize('names', [('91001',), ('91001', '91002'), ('91001', '91001-2', '91002')])
def test_small_invoice_batches_are_accepted(tmp_path, names):
    path = tmp_path / 'invoices.xlsx'
    path.write_bytes(source(names))
    assert build_db.detect_file_type(path) == '2025'
    count, pos = build_db.build_2025([path], tmp_path, log=lambda _: None)
    assert count == (1 if len(names) == 1 else 2)
    assert pos == 1


def test_legacy_portal_index_has_actionable_error(tmp_path):
    with pytest.raises(ValueError, match='真实 PO、货号和数量映射'):
        build_db.detect_file_type(tmp_path / 'portal.xls')


@pytest.fixture
def client(tmp_path, monkeypatch):
    data = tmp_path / 'data'
    data.mkdir()
    monkeypatch.setattr(service, 'DATA', str(data))
    monkeypatch.setattr(service, 'UPLOADS', str(tmp_path / 'uploads'))
    monkeypatch.setattr(service, 'TOKEN', '')
    monkeypatch.setattr(service, '_matcher', None)
    monkeypatch.setattr(service, 'state', {'building': False, 'build_log': [], 'build_error': None, 'jobs': {}})
    class SynchronousThread:
        def __init__(self, target, **kwargs): self.target = target
        def start(self): self.target()
    monkeypatch.setattr(service.threading, 'Thread', SynchronousThread)
    service.app.config['TESTING'] = True
    return service.app.test_client(), data


def upload(client, contents, name='invoices.xlsx'):
    return client.post('/admin/rebuild', data={'files': (io.BytesIO(contents), name)})


def test_successful_small_import_and_failed_import_preserve_existing_index(client):
    http, data = client
    assert upload(http, source()).json['ok']
    assert http.get('/admin/db_status').json['error'] is None
    before = {p.name: p.read_bytes() for p in data.iterdir()}
    for contents, name in [(b'broken', 'broken.xlsx'), (b'xls', 'portal.xls'),
                           (source(with_po=False), 'empty.xlsx')]:
        assert upload(http, contents, name).json['ok']
        status = http.get('/admin/db_status').json
        assert status['error'] and not status['building']
        assert {p.name: p.read_bytes() for p in data.iterdir()} == before
        assert status['status']['ready']


def test_mixed_bad_batch_is_not_silently_partially_published(client):
    http, data = client
    upload(http, source())
    before = {p.name: p.read_bytes() for p in data.iterdir()}
    http.post('/admin/rebuild', data={'files': [
        (io.BytesIO(source(('92002',))), 'good.xlsx'), (io.BytesIO(b'bad'), 'bad.xlsx')]})
    assert http.get('/admin/db_status').json['error']
    assert {p.name: p.read_bytes() for p in data.iterdir()} == before


def test_build_failure_preserves_both_index_and_metadata(client, monkeypatch):
    http, data = client
    upload(http, source())
    before = {p.name: p.read_bytes() for p in data.iterdir()}
    def fail_after_writing(paths, destination, log):
        Path(destination, '发票DB_2025全年.json').write_text('{}')
        raise ValueError('synthetic parser failure')
    monkeypatch.setattr(build_db, 'build_2025', fail_after_writing)
    upload(http, source())
    assert 'synthetic' in http.get('/admin/db_status').json['error']
    assert {p.name: p.read_bytes() for p in data.iterdir()} == before


def test_preserves_metadata_for_unmodified_invoice_type(client):
    http, data = client
    (data / 'meta.json').write_text(json.dumps({'files_zb': ['old-zb.xlsx']}))
    upload(http, source())
    assert json.loads((data / 'meta.json').read_text())['files_zb'] == ['old-zb.xlsx']


def test_publish_failure_rolls_back_previously_replaced_files(client, monkeypatch):
    http, data = client
    upload(http, source())
    before = {p.name: p.read_bytes() for p in data.iterdir()}
    real_replace = service.os.replace
    calls = []
    def fail_once(src, dst):
        calls.append(str(src))
        if len(calls) == 2:
            raise OSError('synthetic disk failure')
        return real_replace(src, dst)
    monkeypatch.setattr(service.os, 'replace', fail_once)
    upload(http, source(('92002',)))
    assert 'synthetic disk failure' in http.get('/admin/db_status').json['error']
    assert {p.name: p.read_bytes() for p in data.iterdir()} == before


def test_busy_and_empty_upload_do_not_leave_building_flag(client):
    http, _ = client
    assert http.post('/admin/rebuild').status_code == 400
    assert not service.state['building']
    service.state['building'] = True
    assert upload(http, source()).status_code == 409


def test_ui_uses_failure_status_instead_of_unconditional_success():
    html = (Path(service.BASE) / 'templates/index.html').read_text()
    assert "toast(s.error ? '建库失败：' + s.error : '建库完成')" in html


def test_same_upload_names_preserve_both_invoices(client):
    http, data = client
    files = [(io.BytesIO(source((number,))), 'invoices.xlsx') for number in ('91001', '92002')]
    http.post('/admin/rebuild', data={'files': files})
    assert http.get('/admin/db_status').json['error'] is None
    assert set(json.loads((data / '发票DB_2025全年.json').read_text())) == {'91001', '92002'}


def test_unmapped_workbook_in_recognized_batch_preserves_index(client):
    http, data = client
    upload(http, source())
    before = {p.name: p.read_bytes() for p in data.iterdir()}
    files = [(io.BytesIO(source(('92002',))), 'valid.xlsx'),
             (io.BytesIO(source(('93003',), with_po=False)), 'empty.xlsx')]
    http.post('/admin/rebuild', data={'files': files})
    assert http.get('/admin/db_status').json['error']
    assert {p.name: p.read_bytes() for p in data.iterdir()} == before


def test_conflicting_invoice_pages_keep_previous_database(client):
    http, data = client
    upload(http, source())
    before = {p.name: p.read_bytes() for p in data.iterdir()}
    files = [(io.BytesIO(source(po=po)), name) for po, name in
             [('4500000011', 'one.xlsx'), ('4500000022', 'two.xlsx')]]
    http.post('/admin/rebuild', data={'files': files})
    assert '内容不同' in http.get('/admin/db_status').json['error']
    assert {p.name: p.read_bytes() for p in data.iterdir()} == before


def test_zb_unmapped_workbook_keeps_existing_database(client):
    http, data = client
    upload(http, source())
    before = {p.name: p.read_bytes() for p in data.iterdir()}
    files = []
    for filename, valid in [('valid.xlsx', True), ('empty.xlsx', False)]:
        wb = openpyxl.Workbook()
        wb.active.title = '汇总表'
        if valid:
            wb.active.append(['ZB1234', None, '4500000001-1'])
        buf = io.BytesIO()
        wb.save(buf)
        wb.close()
        buf.seek(0)
        files.append((buf, filename))
    http.post('/admin/rebuild', data={'files': files})
    assert 'ZB 业务映射' in http.get('/admin/db_status').json['error']
    assert {p.name: p.read_bytes() for p in data.iterdir()} == before
