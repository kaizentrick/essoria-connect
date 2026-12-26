"""Exercise the online backup with synthetic WAL data and a concurrent commit."""
from contextlib import ExitStack, closing
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from io import BytesIO
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy'))
import backup
import daily_backup as daily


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

    def test_daily_archive_verifies_and_recovers_with_offline_identity(self):
        config = self.root / 'etc/essoria-recovery'
        config.mkdir()
        (config / 'settings.json').write_bytes(b'{}')
        (config / 'r2.cred').write_bytes(b'host-only')
        identity = subprocess.check_output(['age-keygen'], stderr=subprocess.DEVNULL)
        recipient = subprocess.check_output(['age-keygen', '-y'], input=identity).decode().strip()
        receipt = backup.backup(backup.AgeRecipient(recipient), self.root, self.memory)
        archive = Path(receipt['archive'])
        day = archive.name[:8]
        self.assertEqual(daily.local_copy(archive.parent, day, recipient), (archive, receipt))
        self.assertTrue(archive.name.endswith('.tar.gz.age'))
        self.assertNotIn(b'AGE-SECRET-KEY-', (archive.parent / (archive.name.split('.')[0] + '.receipt.json')).read_bytes())
        compressed = subprocess.check_output(['age', '-d', '-i', '-', str(archive)], input=identity)
        with tarfile.open(fileobj=BytesIO(compressed), mode='r:gz') as tar:
            self.assertFalse(any('AGE-SECRET-KEY-' in x for x in tar.getnames()))
            self.assertIn(backup.archive_name(config / 'settings.json'), tar.getnames())
            self.assertNotIn(backup.archive_name(config / 'r2.cred'), tar.getnames())
            for name in backup.DATABASES:
                db = tar.extractfile(backup.archive_name(self.data / name)).read()
                self.assertTrue(db.startswith(b'SQLite format 3'))
        archive.write_bytes(b'broken')
        with self.assertRaises(ValueError):
            daily.local_copy(archive.parent, day, recipient)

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


class OffsiteBackup(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / 'copy.age'
        self.payload = secrets.token_bytes(200)
        self.path.write_bytes(self.payload)
        self.receipt = {'bytes':len(self.payload), 'sha256':backup.digest(BytesIO(self.payload))}
        self.client = MagicMock()
        self.client.list_objects_v2.return_value = {'IsTruncated':False, 'KeyCount':0}
        self.client.list_multipart_uploads.return_value = {}
        now = datetime.now(timezone.utc)
        self.obj = {'ContentLength':len(self.payload), 'LastModified':now,
                    'Expiration':'expiry-date="' + format_datetime(now + timedelta(days=27), usegmt=True) + '"'}
        self.client.get_object.side_effect = lambda **kw: dict(self.obj, Body=BytesIO(self.payload))
        self.state = {}

    def publish(self):
        return daily.publish(self.state, self.client, 'test-bucket', '2026-01-02', self.path, self.receipt)

    def test_lost_ack_reconciled_and_same_day_never_overwritten(self):
        self.client.put_object.side_effect = TimeoutError()
        self.assertEqual(self.publish(), 200)
        self.assertEqual(self.client.put_object.call_args.kwargs['StorageClass'], 'STANDARD')
        self.client.list_objects_v2.return_value.update(KeyCount=1, Contents=[
            dict(Key='daily/2026-01-02.tar.gz.age', Size=200, StorageClass='STANDARD')])
        self.assertEqual(self.publish(), 200)
        self.assertEqual(self.client.put_object.call_count, 1)
        self.payload = b'x'*200
        with self.assertRaisesRegex(ValueError, 'Unverified'):
            self.publish()
        self.assertEqual(self.client.put_object.call_count, 1)

    def test_wrong_expiry_or_truncated_remote_never_counts_as_success(self):
        for change in ({'Expiration':''}, {'ContentLength':0},
                       {'Expiration':'expiry-date="Fri, 01 Jan 2049 00:00:00 GMT"'}):
            with patch.dict(self.obj, change), self.assertRaises(ValueError):
                self.publish()
            self.assertEqual(self.state['state'], 'verify')

    def test_free_tier_stops_before_upload_even_with_foreign_objects(self):
        listing = self.client.list_objects_v2.return_value
        listing.update(KeyCount=1,Contents=[dict(Key='manual', Size=daily.MAX_BYTES-199, StorageClass='STANDARD')])
        for issue in ({}, {'IsTruncated':True}, {'KeyCount':2}):
            with patch.dict(listing, issue), self.assertRaises(ValueError):
                self.publish()
        listing['Contents'][0]['Size'] = 1
        for issue in ({'IsTruncated': True}, {'KeyCount': 0}):
            with patch.dict(listing, issue), self.assertRaises(ValueError):
                self.publish()
        self.client.list_multipart_uploads.return_value = {'Uploads':[{}]}
        with self.assertRaises(ValueError):
            self.publish()
        self.client.put_object.assert_not_called()
        self.client.delete_object.assert_not_called()

    def test_failure_notifies_only_the_owner_without_raw_errors(self):
        status = self.path.parent / 'backup.json'
        status.write_text(json.dumps({'state':'budget','at':int(daily.time.time()*1000)}))
        config = {'alert':'owner@example.test', 'user':'sender@example.test', 'pass':'SENSITIVE'}
        with patch.object(daily, 'STATUS', status), patch.object(daily, 'private_json', return_value=config), \
                patch.object(daily.smtplib,'SMTP_SSL') as server, patch.dict(os.environ, SERVICE_RESULT='success'):
            smtp = server.return_value.__enter__.return_value
            smtp.send_message.return_value = {}
            daily.failed_service()
            server.assert_not_called()
            os.environ['SERVICE_RESULT'] = 'exit-code'
            daily.failed_service()
            email = smtp.send_message.call_args.args[0]
            self.assertEqual(email['To'],config['alert'])
            self.assertIn('margen',email.get_content())
            self.assertNotIn('SENSITIVE',email.as_string())
            status.write_text('{"state":"budget","at":null}')
            daily.failed_service()
            self.assertEqual(json.loads(status.read_text())['state'], 'service')
            self.assertEqual(smtp.send_message.call_count, 2)

    def test_status_refuses_a_redirected_directory(self):
        folder = self.path.parent / 'maintenance'
        folder.symlink_to(self.path.parent, target_is_directory=True)
        with patch.object(daily, 'STATUS', folder / 'backup.json'), self.assertRaises(OSError):
            daily.save_status({'state':'ok'})
        self.assertFalse((self.path.parent / 'backup.json').exists())


if __name__ == '__main__':
    os.umask(0o077)
    unittest.main()
