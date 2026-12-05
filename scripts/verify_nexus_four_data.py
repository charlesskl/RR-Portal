#!/usr/bin/env python3
"""Verify the four-module acceptance bundle; optionally copy a historical index.

Default is read-only. Installing requires an explicitly named EMPTY directory.
Never replaces a running service's data, enables an account, or deploys anything.
"""
import argparse
import hashlib
import json
import shutil
from pathlib import Path

DEFAULT_BUNDLE = Path(__file__).resolve().parents[1] / 'docs/acceptance/nexus-four-20261205'
INDEX_NAMES = (
    '发票DB_2025全年.json', 'PO到发票_2025全年.json',
    'ZB映射_PO行号到发票.json', 'ZB实体sheet_PO映射.json',
    'ZB实体sheet_明细.json', 'meta.json',
)


def verify(bundle):
    bundle = Path(bundle).resolve()
    manifest = json.loads((bundle / 'manifest.json').read_text(encoding='utf-8'))
    seen, total = set(), 0
    for entry in manifest['files']:
        relative = Path(entry['path'])
        if relative.is_absolute() or '..' in relative.parts or entry['path'] in seen:
            raise ValueError('清单包含不安全或重复路径')
        path = bundle / relative
        if path.is_symlink() or not path.resolve().is_relative_to(bundle):
            raise ValueError('资料不能通过链接指向包外')
        seen.add(entry['path'])
        digest = hashlib.sha256()
        size = 0
        with path.open('rb') as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b''):
                size += len(chunk)
                digest.update(chunk)
        if size != entry['bytes'] or digest.hexdigest() != entry['sha256']:
            raise ValueError(f'资料校验失败：{relative}')
        total += size
    for name in INDEX_NAMES:
        if f'invoice-index/{name}' not in seen:
            raise ValueError(f'索引缺项：{name}')
        value = json.loads((bundle / 'invoice-index' / name).read_text(encoding='utf-8'))
        if not isinstance(value, list if name == 'ZB实体sheet_明细.json' else dict):
            raise ValueError(f'索引结构错误：{name}')
    return {'files': len(seen), 'bytes': total, 'sha256': 'all matched'}


def install_index(bundle, destination):
    verify(bundle)
    destination = Path(destination)
    if destination.is_symlink() or (destination.exists() and (not destination.is_dir() or any(destination.iterdir()))):
        raise ValueError('目标必须是新建或空目录；禁止覆盖现有生产库')
    destination.mkdir(parents=True, exist_ok=True)
    for name in INDEX_NAMES:
        # Exclusive creation protects against a concurrent writer as well.
        with (Path(bundle) / 'invoice-index' / name).open('rb') as src:
            with (destination / name).open('xb') as dst:
                shutil.copyfileobj(src, dst)
    return {'installed': len(INDEX_NAMES), 'destination': str(destination),
            'warning': '历史索引只用于隔离验收；未启动服务，未覆盖现有库'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bundle', type=Path, default=DEFAULT_BUNDLE)
    parser.add_argument('--install-invoice-index', type=Path, metavar='EMPTY_DIRECTORY')
    args = parser.parse_args()
    result = install_index(args.bundle, args.install_invoice_index) if args.install_invoice_index else verify(args.bundle)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
