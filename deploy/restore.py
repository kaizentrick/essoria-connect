"""Offline restore of a v2 point and its encrypted neighbors into a new directory."""
from contextlib import contextmanager
import gzip
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tarfile
import tempfile

from backup import AgeIdentity, CHUNK, DATABASES, check_database, cipher, installation
from differential import BLOCK, POINT, SOFTWARE, SUFFIX, checked, checksum

DATA = Path('var/lib/essoria-connect')
APP = Path('opt/essoria-connect')


@contextmanager
def contents(key, path):
    with cipher(key, decrypt=path) as pipe, gzip.GzipFile(fileobj=pipe) as gz:
        with tarfile.open(fileobj=gz, mode='r|') as tar:
            yield tar
        # Consume the authenticated end of the age stream even when only one member was needed.
        while gz.read(CHUNK):
            pass


def metadata(tar, name):
    entry = tar.next()
    if not entry or entry.name != 'essoria-recovery.json' or not entry.isfile() or entry.size > 16384:
        raise ValueError('Missing recovery manifest')
    with tar.extractfile(entry) as f:
        manifest = json.load(f)
    if (manifest['format'] != 2 or manifest['name'] != name or not re.fullmatch(POINT, name)
            or not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}', manifest['release'])):
        raise ValueError('Wrong recovery point')
    return manifest


def safe_member(member, dest):
    if (member.name.startswith('/') or '..' in Path(member.name).parts
            or not (member.isfile() or member.isdir() or member.issym())
            or (member.issym() and not member.name.startswith('runtime/node_modules/'))):
        raise ValueError('Unsafe recovery entry')
    tarfile.data_filter(member, dest)
    # data_filter validates containment but would discard Linux ownership and permissions.
    return member.replace(mode=member.mode & 0o777, uname='', gname='')


def rebuild(key, archive, path, size):
    patch = path.with_name(path.name + '.pages')
    with contents(key, archive) as tar:
        origin = metadata(tar, archive.name.removesuffix(SUFFIX))
        if origin['base']:
            raise ValueError('A differential cannot be a base')
        for entry in tar:
            if entry.name == str(DATA / DATABASES[0]) and entry.isfile():
                with tar.extractfile(entry) as src, path.open('xb') as dst:
                    shutil.copyfileobj(src, dst, CHUNK)
    if checksum(path) != origin['databases'][DATABASES[0]]:
        raise ValueError('Invalid full database')
    with patch.open('rb') as changes, path.open('r+b') as db:
        last = -1
        while index := changes.read(4):
            offset = int.from_bytes(index, 'big') * BLOCK
            if len(index) != 4 or offset <= last or offset >= size or offset > db.seek(0, os.SEEK_END):
                raise ValueError('Invalid block position')
            count = min(BLOCK, size - offset)
            data = changes.read(count)
            if len(data) != count:
                raise ValueError('Truncated block')
            db.seek(offset)
            db.write(data)
            last = offset
        if size > db.seek(0, os.SEEK_END):
            raise ValueError('Incomplete differential')
        db.truncate(size)
    mode = patch.stat()
    if os.geteuid() == 0:
        os.chown(path, mode.st_uid, mode.st_gid)
    path.chmod(mode.st_mode & 0o777)
    patch.unlink()


def restore(key, point, target):
    if target.exists() or target.is_symlink() or not point.is_file() or point.is_symlink():
        raise ValueError('Expected an encrypted file and an unused destination')
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        root = Path(tmp) / 'root'
        root.mkdir(mode=0o700)
        with contents(key, point) as tar:
            manifest = metadata(tar, point.name.removesuffix(SUFFIX))
            tar.extractall(root, members=(m for m in tar if m.name != 'essoria-recovery.json'),
                           filter=safe_member, numeric_owner=True)
        if manifest['base']:
            full = checked(point.parent, manifest['base'], POINT)
            rebuild(key, full, root / DATA / DATABASES[0], manifest['size'])
        for name in DATABASES:
            path = root / DATA / name
            if checksum(path) != manifest['databases'][name]:
                raise ValueError('Restored database mismatch')
            check_database(path)

        software = checked(point.parent, manifest['software'], SOFTWARE)
        with contents(key, software) as tar:
            tar.extractall(root, filter=safe_member, numeric_owner=True)
        release = root / APP / 'releases' / manifest['release']
        (root / 'runtime/bin/node').rename(release / 'bin/node')
        (root / 'runtime/node_modules').rename(release / 'node_modules')
        (root / 'runtime/bin').rmdir()
        (root / 'runtime').rmdir()
        (root / APP / 'current').symlink_to('releases/' + manifest['release'])
        _, _, _, _, required = installation(root)
        if set(manifest['required']) != {str(p.relative_to(root)) for p in required}:
            raise ValueError('Incomplete installation')
        target.mkdir(mode=0o700)
        root.rename(target)
    return manifest


if __name__ == '__main__':
    os.umask(0o077)
    if len(sys.argv) != 3:
        sys.exit('Usage: restore.py POINT.tar.gz.age NEW_DIRECTORY < identity')
    outcome = restore(AgeIdentity(sys.stdin.buffer.read(4097)), Path(sys.argv[1]).absolute(),
                      Path(sys.argv[2]).absolute())
    print('Verified recovery:', outcome['name'], outcome['release'])
