#!/usr/bin/env python3
"""Online recovery archive. Manual copies use stdin, daily copies use age."""
from contextlib import ExitStack, closing, contextmanager
from datetime import datetime, timezone
import fcntl
import gzip
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile
import time


DATABASES = ('whatsapp.sqlite', 'oauth.sqlite')
SUFFIXES = ('', '-wal', '-shm', '-journal')
CHUNK = 1024 * 1024


def private_json(path):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as f:
        meta = os.fstat(f.fileno())
        if not stat.S_ISREG(meta.st_mode) or meta.st_mode & 0o077 or meta.st_size > 16384:
            raise ValueError('Unsafe configuration')
        return json.load(f)


def digest(stream):
    h = hashlib.sha256()
    while block := stream.read(CHUNK):
        h.update(block)
    return h.hexdigest()


@contextmanager
def snapshots(data, memory):
    """Pin both WAL read views before copying either database. Never start a writer."""
    originals = [data / name for name in DATABASES]
    if any(p.is_symlink() or not p.is_file() for p in originals):
        raise RuntimeError('Missing or unsafe database')
    with tempfile.TemporaryDirectory(prefix='essoria-snapshot-', dir=memory) as tmp:
        files = {}
        with ExitStack() as stack:
            readers = []
            required = 32 * CHUNK
            deadline = time.monotonic() + 120

            def progress(status, remaining, total):
                if time.monotonic() > deadline:
                    raise TimeoutError('SQLite backup timed out')

            for src in originals:
                reader = stack.enter_context(closing(sqlite3.connect(
                    src.as_uri() + '?mode=ro', uri=True, timeout=5)))
                reader.execute('PRAGMA query_only=ON')
                reader.execute('BEGIN')
                reader.execute('SELECT count(*) FROM sqlite_schema').fetchone()
                required += reader.execute('PRAGMA page_count').fetchone()[0] * \
                    reader.execute('PRAGMA page_size').fetchone()[0]
                readers.append((src, reader))
            if shutil.disk_usage(tmp).free < required:
                raise RuntimeError('Insufficient private memory for SQLite snapshots')
            for src, reader in readers:
                dest = Path(tmp) / src.name
                with closing(sqlite3.connect(dest)) as writer:
                    reader.backup(writer, pages=512, progress=progress, sleep=0.05)
                files[src] = dest
        # Release the readers before integrity checks, compression and encryption.
        for dest in files.values():
            check_database(dest)
        yield files


def check_database(path):
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True)) as db:
        db.execute('PRAGMA trusted_schema=OFF')
        if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise RuntimeError('SQLite integrity check failed')
        if db.execute('PRAGMA foreign_key_check').fetchone() is not None:
            raise RuntimeError('SQLite foreign key check failed')


class AgeIdentity:
    def __init__(self, identity):
        if not 0 < len(identity) <= 4096:
            raise ValueError('Invalid age identity')
        self.identity = identity


class AgeRecipient(AgeIdentity):
    """Keep the recovery identity off the server. A one-use recipient enables local verification."""
    def __init__(self, public):
        if not re.fullmatch(r'age1[a-z0-9]{58}', public):
            raise ValueError('Invalid backup recipient')
        self.public = public
        super().__init__(subprocess.check_output(['age-keygen'], stderr=subprocess.DEVNULL))
        self.verifier = subprocess.check_output(
            ['age-keygen', '-y'], input=self.identity, stderr=subprocess.DEVNULL
        ).decode().strip()


@contextmanager
def cipher(key, decrypt=None, output=None):
    r, w = os.pipe()
    try:
        with os.fdopen(w, 'wb') as fd:
            if isinstance(key, AgeIdentity):
                if decrypt:
                    fd.write(key.identity)
                    args = ['age', '-d', '-i', '/dev/fd/' + str(r), str(decrypt)]
                else:
                    args = ['age', '-r', key.public, '-r', key.verifier]
            else:
                fd.write(key + b'\n')
                args = ['openssl', 'enc', '-aes-256-cbc', '-pbkdf2', '-iter', '200000',
                        '-pass', 'fd:' + str(r)]
                args += ['-d', '-in', str(decrypt)] if decrypt else ['-salt']
        with subprocess.Popen(args, pass_fds=(r,), stderr=subprocess.DEVNULL,
                              stdin=subprocess.DEVNULL if decrypt else subprocess.PIPE,
                              stdout=subprocess.PIPE if decrypt else output) as child:
            try:
                with (child.stdout if decrypt else child.stdin) as stream:
                    yield stream
            except BaseException:
                child.kill()
                raise
            if child.wait():
                raise RuntimeError('Encryption or read-back failed')
    finally:
        os.close(r)


def archive_name(path):
    return str(path).lstrip('/')


def pack(key, partial, paths, files, *, base=Path('/'), omit=(), manifest=None):
    excluded = {str(p.relative_to(base)) + suffix for p in files for suffix in SUFFIXES}
    excluded.update(str(p.relative_to(base)) for p in omit)
    expected = {}
    with os.fdopen(os.open(partial, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb') as output:
        with cipher(key, output=output) as pipe, \
             gzip.GzipFile(fileobj=pipe, mode='wb', compresslevel=3) as gz, \
             tarfile.open(fileobj=gz, mode='w|', dereference=False) as tar:
            if manifest:
                content = json.dumps(manifest, sort_keys=True).encode()
                info = tarfile.TarInfo('essoria-recovery.json')
                info.size = len(content)
                tar.addfile(info, BytesIO(content))
                expected[info.name] = hashlib.sha256(content).hexdigest()
            for path, name in paths.items():
                tar.add(path, arcname=name,
                        filter=lambda entry: None if entry.name in excluded else entry)
            for original, db in files.items():
                name = str(original.relative_to(base))
                if manifest and manifest.get('base') and original.name == DATABASES[0]:
                    name += '.pages'
                info = tar.gettarinfo(str(db), arcname=name)
                src = original.stat()
                info.uid, info.gid, info.mode = src.st_uid, src.st_gid, stat.S_IMODE(src.st_mode)
                info.uname = info.gname = ''
                with db.open('rb') as f:
                    expected[name] = digest(f)
                    f.seek(0)
                    tar.addfile(info, f)
        output.flush()
        os.fsync(output.fileno())
    return expected, excluded


def verify(key, partial, expected, excluded, required):
    pending = dict(expected)
    missing = {archive_name(p) for p in required}
    count = 0
    with cipher(key, decrypt=partial) as pipe, gzip.GzipFile(fileobj=pipe) as gz:
        with tarfile.open(fileobj=gz, mode='r|') as tar:
            for entry in tar:
                count += 1
                if entry.name in excluded and entry.name not in pending:
                    raise RuntimeError('Unexpected SQLite file in archive')
                if entry.isfile():
                    with tar.extractfile(entry) as f:
                        if entry.name in pending:
                            if digest(f) != pending.pop(entry.name):
                                raise RuntimeError('Snapshot digest mismatch')
                        else:
                            while f.read(CHUNK):
                                pass
                    if entry.size:
                        missing.discard(entry.name)
        while gz.read(CHUNK):
            pass
    if pending or missing:
        raise RuntimeError('Incomplete recovery archive')
    return count


def installation(base):
    data = base / 'var/lib/essoria-connect'
    config = base / 'etc/essoria-connect'
    current = base / 'opt/essoria-connect/current'
    release = current.resolve(strict=True)
    paths = [data, config, current, release, current.parent / 'bin']
    units = [base / 'etc/systemd/system' / name for name in (
        'essoria-connect.service', 'essoria-connect-tunnel.service',
        'essoria-connect-backup-retention.service', 'essoria-connect-backup-retention.timer')]
    paths += units
    recovery = [units[2].parent / (units[2].name + '.d/r2.conf'),
                base / 'etc/essoria-recovery/settings.json',
                base / 'usr/local/lib/essoria-recovery/backup.py',
                base / 'usr/local/lib/essoria-recovery/daily_backup.py',
                base / 'usr/local/lib/essoria-recovery/differential.py',
                base / 'usr/local/lib/essoria-recovery/restore.py']
    # Recreate the host-bound R2 credential on restore, never archive its wrapping key.
    paths += recovery
    required = [data / 'master.key', data / 'admin.token', config / 'runtime.env',
                release / 'bin/node', release / 'dist/cli.js', units[0]]
    # A self-hosted install can omit Stripe, providers and the tunnel. Once
    # configured, those files must be restorable with the same release.
    optional = [config / 'stripe.env', config / 'tunnel-token', current.parent / 'bin/cloudflared',
                *units[1:], *recovery, *(data / 'providers').glob('*.json')]
    required.extend(p for p in optional if p.exists() or p.is_symlink())
    if any(p.is_symlink() or not p.is_file() or not p.stat().st_size for p in required):
        raise RuntimeError('Missing or unsafe recovery file')
    return data, current, release, [p for p in paths if p.exists()], required


def version(path):
    s = path.stat()
    return (s.st_dev, s.st_ino, s.st_size, s.st_ctime_ns, s.st_mtime_ns)


def backup(key, base=Path('/'), memory=Path('/dev/shm')):
    daily = isinstance(key, AgeRecipient)
    if not daily and (not 24 <= len(key) <= 1023 or b'\n' in key or b'\x00' in key):
        raise ValueError('Backup key unavailable')
    root = base / 'var/backups/essoria-connect'
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    data, current, release, paths, required = installation(base)
    with (root / '.backup.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        archive = root / (stamp + ('.tar.gz.age' if daily else '.tar.enc'))
        partial = root / (stamp + '.partial.enc')
        receipt_file = root / (stamp + '.receipt.json')
        pending = root / (stamp + '.receipt.tmp')
        if any(p.exists() or p.is_symlink() for p in (archive, partial, receipt_file, pending)):
            raise FileExistsError('Existing archive preserved')
        original = [version(p) for p in required]
        try:
            with snapshots(data, memory) as files:
                expected, excluded = pack(key, partial, {p: archive_name(p) for p in paths}, files)
            count = verify(key, partial, expected, excluded, required)
            if current.resolve(strict=True) != release or original != [version(p) for p in required]:
                raise RuntimeError('Installation changed during backup')
            with partial.open('rb') as f:
                checksum = digest(f)
            receipt = {'archive': str(archive), 'bytes': partial.stat().st_size, 'sha256': checksum,
                       'verified_entries': count, 'encrypted': True, 'release': release.name,
                       'online_snapshot': True, 'sqlite_integrity': 'ok', 'foreign_keys': 'ok'}
            if daily:
                receipt['recipient'] = key.public
            with pending.open('x') as f:
                json.dump(receipt, f, indent=2)
                f.write('\n')
                f.flush()
                os.fsync(f.fileno())
            partial.rename(archive)
            pending.rename(receipt_file)
            return receipt
        finally:
            partial.unlink(missing_ok=True)
            pending.unlink(missing_ok=True)


if __name__ == '__main__':
    os.umask(0o077)
    print(json.dumps(backup(sys.stdin.buffer.read().strip())))
