import hashlib
import importlib.util
import json
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location('bundle_check', Path(__file__).resolve().parents[1] / 'verify_nexus_four_data.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


@pytest.fixture
def bundle(tmp_path):
    root = tmp_path / 'bundle'
    index = root / 'invoice-index'
    index.mkdir(parents=True)
    entries = []
    for name in module.INDEX_NAMES:
        body = b'[]' if name == 'ZB实体sheet_明细.json' else b'{}'
        (index / name).write_bytes(body)
        entries.append({'path': 'invoice-index/' + name, 'bytes': len(body), 'sha256': hashlib.sha256(body).hexdigest()})
    (root / 'manifest.json').write_text(json.dumps({'files': entries}))
    return root


def test_readonly_validation_and_explicit_install(bundle, tmp_path):
    assert module.verify(bundle)['files'] == 6
    target = tmp_path / 'isolated-index'
    result = module.install_index(bundle, target)
    assert result['installed'] == 6
    assert {p.name for p in target.iterdir()} == set(module.INDEX_NAMES)
    with pytest.raises(ValueError, match='禁止覆盖'):
        module.install_index(bundle, target)


def test_tampered_input_is_never_installed(bundle, tmp_path):
    (bundle / 'invoice-index/meta.json').write_text('{"modified": true}')
    target = tmp_path / 'never-created'
    with pytest.raises(ValueError, match='校验失败'):
        module.install_index(bundle, target)
    assert not target.exists()


def test_outside_paths_and_links_are_rejected(bundle, tmp_path):
    manifest = json.loads((bundle / 'manifest.json').read_text())
    manifest['files'][0]['path'] = '../outside.json'
    (bundle / 'manifest.json').write_text(json.dumps(manifest))
    with pytest.raises(ValueError, match='不安全'):
        module.verify(bundle)


def test_nonempty_target_is_untouched(bundle, tmp_path):
    target = tmp_path / 'production'
    target.mkdir()
    (target / 'sentinel.txt').write_text('do not replace')
    with pytest.raises(ValueError):
        module.install_index(bundle, target)
    assert (target / 'sentinel.txt').read_text() == 'do not replace'
    assert len(list(target.iterdir())) == 1
