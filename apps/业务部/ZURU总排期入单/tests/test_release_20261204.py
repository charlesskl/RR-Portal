"""Synthetic regression fixtures only; no customer documents."""
import copy
import io
from pathlib import Path
from types import SimpleNamespace
from zipfile import ZipFile
import openpyxl
import app as web
import master_schedule as ms
from excel_po_parser import ExcelPOParser


def make_po(path, manual=False):
    wb = openpyxl.Workbook()
    s = wb.active
    for cell, value in {
        'A5': 'Date:', 'E5': '2026-12-01',
        'A6': 'ZURU Inc PO#', 'E6': 'TEST009' if manual else '4500999999',
        'A7': 'Customer Name:', 'E7': 'EXAMPLE CUSTOMER',
        'A8': 'Customer PO#:', 'U5': 'Shipment Date:', 'X5': '2027-01-15',
        'U10': 'Destination Country:', 'X10': 'Japan,Japan',
        'A13': 'Line', 'B13': 'SKU', 'C13': 'SKU-SPEC', 'F13': 'Description' if manual else 'Name',
        'I13': 'Inner', 'M13': 'Outer', 'T13': 'Delivery Date',
        'V13': 'Price USD', 'W13': 'QTY PCS', 'Y13': 'Total USD', 'Z13': 'Total CTNS',
        'AD13': 'Customer PO', 'I14': 'PCS', 'M14': 'PCS',
        'A20': 'PRODUCT REQUERIMENTS', 'A21': 'Tracking Code:', 'D21': 'SYNTHETIC DATE CODE',
        'A22': 'Packaging Info:', 'D22': 'SYNTHETIC PACKAGING',
        'A23': 'Remark:', 'D23': 'KEEP THIS REMARK',
        'A24': 'Special Requirments' if manual else 'Order Modifiable Records',
        'D24': 'NOT A REMARK',
    }.items():
        s[cell] = value
    for row, line, qty in [(15, 10, 150), (16, 20, 300)]:
        for col, value in {1: line, 2: '77899SLT', 3: '77899SLT-S001-INT',
                           6: 'Example combo', 9: 0, 13: 75, 20: '2027-01-15',
                           22: 2, 23: qty, 25: qty * 2, 26: qty // 75,
                           30: 'TEST-' + str(line)}.items():
            s.cell(row, col, value)
    wb.save(path)
    wb.close()


def test_manual_template_and_requirements(tmp_path):
    path = tmp_path / 'manual.xlsx'
    make_po(path, manual=True)
    result = ExcelPOParser().parse(path)
    assert result['po_number'] == 'TEST009'
    assert result['destination_cn'] == '手工单/日本'
    assert result['customer_po_header'] == ''
    assert result['remark'] == 'KEEP THIS REMARK'
    assert [x['qty'] for x in result['lines']] == [150, 300]


def test_dual_expansion_and_no_second_expansion():
    lines = [{'sku_spec': '77899SLT-S001-INT', 'line_no': '10', 'qty': 150}]
    before = copy.deepcopy(lines)
    expanded = ms._expand_dual_items(lines)
    assert [x['sku_spec'] for x in expanded] == [
        '77899SLT-77711-S001-INT', '77899SLT-77673-S001-INT']
    assert [x['qty'] for x in expanded] == [150, 150]
    assert ms._expand_dual_items(expanded) == expanded
    assert lines == before
    assert len(ms._expand_dual_items([{'sku_spec': 'MEC426-S001'}])) == 2
    assert len(ms._expand_dual_items([{'sku_spec': '778990-S001'}])) == 1


def test_walmart_detection_and_ignore_boundaries(monkeypatch):
    assert ms.is_walmart_customer('Wal-mart USA')
    assert not ms.is_walmart_customer('WALGREENS')
    monkeypatch.setattr(web, '_load_ignore_items', lambda: {'77904'})
    orders, report = web._filter_ignored([{'lines': [
        {'sku_spec': 'SLB-77904-P1'}, {'sku_spec': '779040-S001'}]}])
    assert orders[0]['lines'] == [{'sku_spec': '779040-S001'}]
    assert report[0]['item'] == '77904'


def test_upload_generates_four_rows_and_two_series_sheets(tmp_path, monkeypatch):
    for key in ['UPLOAD_FOLDER', 'MASTER_FOLDER', 'EXPORT_FOLDER']:
        folder = tmp_path / key
        folder.mkdir()
        monkeypatch.setitem(web.app.config, key, str(folder))
    master = tmp_path / 'master.xlsx'
    wb = openpyxl.Workbook()
    wb.active.title = '总排期'
    wb.active['D1'] = 'PO'
    wb.save(master)
    wb.close()
    original = master.read_bytes()
    monkeypatch.setattr(web, '_get_master_path', lambda: str(master))
    monkeypatch.setattr(ms, '_COM_AVAILABLE', True)
    po = tmp_path / 'example.xlsx'
    make_po(po)
    response = web.app.test_client().post('/api/master-schedule-upload',
        data={'files': [(io.BytesIO(po.read_bytes()), 'example.xlsx'),
                        (io.BytesIO(po.read_bytes()), 'same.xlsx')]})
    result = response.get_json()
    assert response.status_code == 200, result
    assert result['new_count'] == 4
    assert result['dedup_report']
    out = Path(web.app.config['EXPORT_FOLDER']) / result['export_file']
    wb = openpyxl.load_workbook(out, read_only=True, data_only=False)
    assert set(wb.sheetnames) >= {'新单数据', '77711', '77673'}
    assert wb['新单数据'].max_row == 5
    for name in ['77711', '77673']:
        s = wb[name]
        assert s.max_row == 3
        assert [s.cell(r, 9).value for r in [2, 3]] == [150, 300]
        assert all(s.cell(r, 12).data_type == 'f' for r in [2, 3])
        assert all('KEEP THIS REMARK' in s.cell(r, 15).value for r in [2, 3])
    wb.close()
    assert master.read_bytes() == original


def test_textbox_remark_is_read_from_active_sheet_only(tmp_path):
    x = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
    a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
    s = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
    r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
    p = 'http://schemas.openxmlformats.org/package/2006/relationships'
    path = tmp_path / 'shapes.xlsx'
    with ZipFile(path, 'w') as z:
        z.writestr('xl/worksheets/sheet2.xml', f'<worksheet xmlns="{s}" xmlns:r="{r}"><drawing r:id="rId1"/></worksheet>')
        z.writestr('xl/worksheets/_rels/sheet2.xml.rels',
            f'<Relationships xmlns="{p}"><Relationship Id="rId1" Target="../drawings/drawing2.xml"/></Relationships>')
        z.writestr('xl/drawings/drawing2.xml', f'<x:wsDr xmlns:x="{x}" xmlns:a="{a}"><x:oneCellAnchor><x:from><x:row>19</x:row></x:from><x:grpSp><x:sp><x:txBody><a:p><a:r><a:t>Example EAN 1234567890123</a:t></a:r></a:p></x:txBody></x:sp></x:grpSp></x:oneCellAnchor></x:wsDr>')
        z.writestr('xl/drawings/drawing1.xml', '<invalid-unrelated-data/>')
    class Sheet:
        _worksheet_path = 'xl/worksheets/sheet2.xml'
        def iter_rows(self, **kwargs):
            for row in range(1, 25):
                yield [SimpleNamespace(value={17: 'PRODUCT REQUERIMENTS', 21: 'Order Modifiable Records'}.get(row))]
    reqs = {'remark': '', 'packaging_info': '', 'tracking_code': ''}
    notes = []
    ExcelPOParser._supplement_requirements_shapes(path, Sheet(), reqs, notes)
    assert reqs['remark'] == 'Example EAN 1234567890123'
    assert notes


def test_sparse_master_with_blank_first_column_and_gap(tmp_path):
    master = tmp_path / 'sparse.xlsx'
    wb = openpyxl.Workbook()
    ws = wb.active
    for row in [2, 620]:
        ws.cell(row, ms.COL['po'], 'PO-1')
        ws.cell(row, ms.COL['item'], 'SKU-' + str(row))
    wb.save(master)
    wb.close()
    index, _, last_row = ms._build_index(master)
    assert [index[('PO-1', 'SKU-' + str(row))] for row in [2, 620]] == [2, 620]
    assert last_row == 620


def test_confirmed_pack_counts_and_amounts_in_both_exports(tmp_path):
    master = tmp_path / 'master.xlsx'
    wb = openpyxl.Workbook()
    wb.save(master)
    wb.close()
    orders = [{'po_number': 'TEST-1', 'lines': [
        {'sku': 'S1', 'qty': 103, 'price': 4, 'is_mixed_carton': True, 'carton_count': 10},
        {'sku': 'S2', 'qty': 160, 'price': 7, 'is_pallet': True, 'pallet_count': 2},
        {'sku': 'S3', 'qty': 100, 'price': 4, 'outer_qty': 10}]}]
    for path in [ms.generate_excel(orders, str(tmp_path))['path'],
                 ms.write_orders(str(master), orders, str(tmp_path))['export_file']]:
        with open(tmp_path / path, 'rb') as source:
            wb = openpyxl.load_workbook(source)
        ws = wb.active
        assert [ws[f'L{r}'].value for r in [2, 3]] == [10, 2]
        assert [ws[f'R{r}'].value for r in [2, 3, 4]] == ['=L2*Q2', '=L3*Q3', '=I4*Q4']
        wb.close()
