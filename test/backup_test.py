"""Exercise the online backup with synthetic WAL data and a concurrent commit."""
from contextlib import ExitStack, closing
import importlib.util
import os
from pathlib import Path
import secrets
import sqlite3
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('backup', Path(__file__).resolve().parents[1] / 'deploy/backup.py')
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class OnlineBackup(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.data = self.root / 'var/lib/essoria-connect'
        self.memory = self.root / 'memory'
        self.memory.mkdir()
        self.data.mkdir(parents=True)
        self.key = secrets.token_hex(32).encode()
        self.live = []
        for name in backup.DATABASES:
            db = stack.enter_context(closing(sqlite3.connect(self.data / name)))
            db.executescript('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;'
                             'CREATE TABLE items(n); INSERT INTO items VALUES (1);')
            self.live.append(db)
        app = self.root / 'opt/essoria-connect'
        for p in (self.data / 'master.key', self.data / 'admin.token',
                  self.root / 'etc/essoria-connect/runtime.env', app / 'releases/a/bin/node',
                  self.root / 'etc/systemd/system/essoria-connect.service',
                  app / 'releases/a/dist/cli.js'):
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_bytes(b'synthetic')
        (app / 'current').symlink_to('releases/a')

    def test_live_recovery(self):
        real_pack = backup.pack

        def concurrent(*args):
            for db in self.live:
                db.executescript('INSERT INTO items VALUES (2);')
            return real_pack(*args)

        with patch.object(backup, 'pack', concurrent):
            receipt = backup.backup(self.key, self.root, self.memory)
        self.assertEqual(list(self.memory.iterdir()), [])
        self.assertTrue(receipt['online_snapshot'])
        self.assertEqual(receipt['foreign_keys'], 'ok')
        archive = Path(receipt['archive'])
        self.assertEqual(archive.stat().st_mode & 0o777, 0o600)
        self.assertTrue(archive.read_bytes().startswith(b'Salted__'))
        seen = []
        with backup.cipher(self.key, decrypt=archive) as pipe:
            with tarfile.open(fileobj=pipe, mode='r|gz') as tar:
                for entry in tar:
                    self.assertFalse(entry.name.endswith(('-wal', '-shm', '-journal')))
                    name = Path(entry.name).name
                    if name in backup.DATABASES:
                        self.assertEqual(entry.name, backup.archive_name(self.data / name))
                        restored = self.memory / name
                        restored.write_bytes(tar.extractfile(entry).read())
                        seen.append(name)
                        with closing(sqlite3.connect(restored)) as db:
                            self.assertEqual(db.execute('SELECT * FROM items').fetchall(), [(1,)])
            while pipe.read(8192):
                pass
        self.assertCountEqual(seen, backup.DATABASES)
        for db in self.live:
            self.assertEqual(db.execute('SELECT * FROM items').fetchall(), [(1,), (2,)])

    def test_invalid_relationship_rejects_backup(self):
        self.live[0].executescript('PRAGMA foreign_keys=OFF; CREATE TABLE parent(id INTEGER PRIMARY KEY);'
                                   'CREATE TABLE child(id INTEGER REFERENCES parent); INSERT INTO child VALUES (1);')
        self.assertEqual(self.live[0].execute('PRAGMA integrity_check').fetchone(), ('ok',))
        with self.assertRaisesRegex(RuntimeError, 'foreign key'):
            backup.backup(self.key, self.root, self.memory)
        self.assertFalse(list(self.root.rglob('*.enc')))

    def test_missing_provider_or_unwritten_receipt_fails_closed(self):
        provider = self.data / 'providers/mail.json'
        provider.parent.mkdir()
        provider.touch()
        with self.assertRaisesRegex(RuntimeError, 'recovery file'):
            backup.backup(self.key, self.root, self.memory)
        provider.write_bytes(b'{}')
        with patch.object(backup.json, 'dump', side_effect=OSError('receipt')):
            with self.assertRaisesRegex(OSError, 'receipt'):
                backup.backup(self.key, self.root, self.memory)
        for pattern in ('*.enc', '*.receipt.*'):
            self.assertFalse(list(self.root.rglob(pattern)))

    def test_failure_preserves_live_writer(self):
        with patch.object(backup, 'verify', side_effect=RuntimeError('corruption')):
            with self.assertRaisesRegex(RuntimeError, 'corruption'):
                backup.backup(self.key, self.root, self.memory)
        self.assertFalse(list(self.memory.iterdir()))
        self.assertFalse(list(self.root.rglob('*.enc')))
        self.assertFalse(list(self.root.rglob('*.receipt.json')))
        for db in self.live:
            db.executescript('INSERT INTO items VALUES (2);')


if __name__ == '__main__':
    os.umask(0o077)
    unittest.main()
