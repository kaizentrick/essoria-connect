"""Exercise the online backup with synthetic WAL data and a concurrent commit."""
from contextlib import ExitStack, closing
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from io import BytesIO
import json
import os
from pathlib import Path
import secrets
import shutil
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
import differential
import restore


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

    def setup_daily(self):
        self.folder = self.root / 'var/backups/essoria-connect'
        self.folder.mkdir(parents=True)
        self.app = self.root / 'opt/essoria-connect'
        self.release = self.app / 'releases/a'
        self.modules = self.release / 'node_modules'
        self.modules.mkdir()
        (self.modules / 'cli').write_text('example')
        (self.modules / 'link').symlink_to('cli')
        (self.app / 'bin').mkdir()
        (self.app / 'bin/cloudflared').write_text('tunnel')
        (self.data / 'master.key').chmod(0o600)
        (self.release / 'bin/node').chmod(0o755)
        self.live[0].executescript("""
            CREATE TABLE accounts(account PRIMARY KEY, linked, epoch, unread);
            CREATE TABLE messages(account, id, status, UNIQUE(account, id));
            INSERT INTO accounts VALUES ('a', 1, 8, 2), ('b', 1, 7, 0), ('c', 1, 3, 1);
            INSERT INTO messages VALUES ('a', 10, 'READ'), ('b', 10, 'DELIVERY_ACK'),
                                        ('c', 11, 'SERVER_ACK');
            INSERT INTO items VALUES (randomblob(163840));
        """)
        self.identity = subprocess.check_output(['age-keygen'], stderr=subprocess.DEVNULL)
        self.public = subprocess.check_output(['age-keygen', '-y'], input=self.identity).decode().strip()

    def point(self, day):
        return differential.create(backup.AgeRecipient(self.public), f'2026-01-{day:02}',
                                   f'2026-01-{day-1:02}', self.root, self.memory)

    def recover(self, day, folder=None):
        folder = folder or self.folder
        point = folder / (f'2026-01-{day:02}' + differential.SUFFIX)
        target = self.root / f'restored-{day}'
        restore.restore(backup.AgeIdentity(self.identity), point, target)
        return target

    def test_offsite_only_recovery_pins_two_views_and_reuses_runtime_across_releases(self):
        self.setup_daily()
        first = self.point(1)
        new = self.app / 'releases/b'
        shutil.copytree(self.release, new, symlinks=True)
        (new / 'dist/cli.js').write_bytes(b'updated')
        (self.app / 'current').unlink()
        (self.app / 'current').symlink_to(new)
        self.live[0].executescript("INSERT INTO messages VALUES ('c', 12, 'READ');"
                                   "UPDATE messages SET status='READ' WHERE account='b';"
                                   "INSERT INTO items VALUES (randomblob(12345));")
        self.live[1].executescript('INSERT INTO items VALUES (2);')
        real_pack = differential.pack

        def concurrent(*args, **kwargs):
            self.live[0].executescript("INSERT INTO messages VALUES ('b', 13, 'READ');")
            self.live[1].executescript('INSERT INTO items VALUES (3);')
            return real_pack(*args, **kwargs)

        with patch.object(differential, 'pack', concurrent):
            second = self.point(2)
        self.assertEqual(self.point(2), second)
        self.assertEqual(second['base'], differential.reference(first))
        self.assertEqual(first['software'], second['software'])
        self.assertLess(second['bytes'], first['bytes'])
        self.assertEqual(len(list(self.folder.glob('*tar.gz.age'))), 3)
        # Recover without any original database, index, sidecar receipt or server-only key.
        offsite = self.root / 'offsite'
        offsite.mkdir()
        for p in self.folder.glob('*tar.gz.age'):
            shutil.copy(p, offsite)
        initial = self.recover(1, offsite)
        result = self.recover(2, offsite)
        self.assertEqual((initial / 'opt/essoria-connect/current').resolve().name, 'a')
        current = result / 'opt/essoria-connect/current'
        self.assertEqual(current.resolve().name, 'b')
        self.assertEqual((current / 'dist/cli.js').read_bytes(), b'updated')
        self.assertEqual((current / 'node_modules/link').read_text(), 'example')
        self.assertEqual((current / 'bin/node').stat().st_mode & 0o777, 0o755)
        self.assertEqual((result / 'opt/essoria-connect/bin/cloudflared').read_text(), 'tunnel')
        data = result / restore.DATA
        self.assertEqual((data / 'master.key').stat().st_mode & 0o777, 0o600)
        self.assertFalse(list(data.glob('*.sqlite-*')) + list(data.glob('*.pages')))
        with closing(sqlite3.connect(data / 'whatsapp.sqlite')) as db:
            self.assertEqual(db.execute('SELECT * FROM messages ORDER BY account,id').fetchall(),
                             [('a', 10, 'READ'), ('b', 10, 'READ'), ('c', 11, 'SERVER_ACK'), ('c', 12, 'READ')])
            self.assertEqual(db.execute('SELECT * FROM accounts ORDER BY account').fetchall(),
                             self.live[0].execute('SELECT * FROM accounts ORDER BY account').fetchall())
        with closing(sqlite3.connect(data / 'oauth.sqlite')) as db:
            self.assertEqual(db.execute('SELECT n FROM items').fetchall(), [(1,), (2,)])
        self.assertEqual(self.live[0].execute('SELECT count(*) FROM messages').fetchone(), (5,))
        self.assertIsNone(self.point(3)['base'])
        self.assertFalse(list(self.memory.iterdir()))

    def test_shrinking_database_rotated_runtime_and_damaged_index(self):
        self.setup_daily()
        first = self.point(1)
        self.live[0].executescript('DELETE FROM items; VACUUM;')
        self.assertIsNotNone(self.point(2)['base'])
        self.recover(2)
        self.assertIsNone(self.point(3)['base'])
        (self.folder / '.pages').write_bytes(b'corrupt')
        self.assertIsNone(self.point(4)['base'])
        (self.folder / '.pages').unlink()
        self.assertIsNone(self.point(5)['base'])
        self.assertIsNone(self.point(7)['base'])
        (self.modules / 'cli').write_bytes(b'new runtime')
        changed = self.point(8)
        self.assertNotEqual(first['software'], changed['software'])
        self.assertIsNone(changed['base'])
        (self.folder / (first['software']['name'] + differential.SUFFIX)).unlink()
        restored = self.recover(8)
        self.assertEqual((restored / 'opt/essoria-connect/current/node_modules/cli').read_bytes(), b'new runtime')

    def test_missing_changed_or_truncated_parts_never_publish_a_restore(self):
        self.setup_daily()
        self.point(1)
        second = self.point(2)
        target = self.root / 'restored-2'
        for ref in (second['software'], second['base'], second):
            path = self.folder / (ref['name'] + differential.SUFFIX)
            data = path.read_bytes()
            path.write_bytes(data[:-1])
            with self.assertRaises((RuntimeError, ValueError, EOFError, tarfile.TarError)):
                self.recover(2)
            self.assertFalse(target.exists())
            path.write_bytes(data)
        with self.assertRaisesRegex(ValueError, 'unused destination'):
            restore.restore(backup.AgeIdentity(self.identity), path, self.data)
        with self.assertRaises(ValueError):
            differential.checked(self.folder, {'name':'../etc/settings'}, differential.POINT)
        other = backup.AgeRecipient(self.public)
        with self.assertRaises((RuntimeError, ValueError, EOFError, tarfile.TarError)):
            restore.restore(other, path, target)
        self.assertFalse(target.exists())
        path.write_bytes(b'corruption')
        with self.assertRaisesRegex(ValueError, 'changed'):
            self.point(2)

    def test_release_change_during_sealing_never_makes_a_reusable_point(self):
        self.setup_daily()
        self.point(1)
        real_verify = differential.verify

        def changed(*args):
            result = real_verify(*args)
            (self.data / 'master.key').write_bytes(b'replaced')
            return result

        with patch.object(differential, 'verify', changed), self.assertRaisesRegex(RuntimeError, 'changed'):
            self.point(2)
        self.assertFalse(list(self.folder.glob('2026-01-02*')))
        self.point(2)
        self.assertEqual((self.recover(2) / restore.DATA / 'master.key').read_bytes(), b'replaced')

    def test_unsafe_paths_and_symlinks_are_rejected(self):
        self.setup_daily()
        for name in ('../root', '/etc/file', 'runtime/../../bad'):
            with self.assertRaises(ValueError):
                restore.safe_member(tarfile.TarInfo(name), self.root)
        link = tarfile.TarInfo('runtime/node_modules/a')
        link.type, link.linkname = tarfile.SYMTYPE, '../../../root'
        with self.assertRaises(tarfile.FilterError):
            restore.safe_member(link, self.root)
        (self.modules / 'external').symlink_to(self.data / 'master.key')
        with self.assertRaisesRegex(ValueError, 'External'):
            self.point(1)

    def test_split_budget_retention_retries_and_restore_from_r2_only(self):
        self.setup_daily()
        client = MagicMock()
        client.list_multipart_uploads.return_value = {}
        objects, written = {}, {}
        start = datetime(2026, 1, 1, tzinfo=timezone.utc)
        at = start
        state = {}

        def listing(**_):
            return dict(KeyCount=len(objects), IsTruncated=False, Contents=[
                dict(Key=k, Size=len(v), StorageClass='STANDARD') for k, v in objects.items()])

        def put(Key, Body, **_):
            self.assertNotIn(Key, objects)
            objects[Key], written[Key] = Body.read(), at
            if Key.endswith('02.tar.gz.age'):
                raise TimeoutError('lost acknowledgement')

        def get(Key, **_):
            expiry = written[Key] + timedelta(days=27)
            return dict(Body=BytesIO(objects[Key]), ETag='"hash"', LastModified=written[Key],
                        ContentLength=len(objects[Key]),
                        Expiration='expiry-date="' + format_datetime(expiry, usegmt=True) + '"')

        def renew(Key, CopySource, CopySourceIfMatch, **_):
            self.assertEqual(CopySource, dict(Bucket='test', Key=Key))
            self.assertEqual(CopySourceIfMatch, '"hash"')
            written[Key] = max(written.values()) + timedelta(seconds=1)

        def publish(point):
            path = self.folder / (point['name'] + differential.SUFFIX)
            return daily.publish(state, client, 'test', point['name'], path, point)

        client.list_objects_v2.side_effect = listing
        client.get_object.side_effect = get
        client.put_object.side_effect = put
        client.copy_object.side_effect = renew
        first = self.point(1)
        needed = first['bytes'] + first['software']['bytes']
        with patch.object(daily, 'MAX_BYTES', needed-1), self.assertRaises(ValueError):
            publish(first)
        client.put_object.assert_not_called()
        self.assertEqual(publish(first), needed)
        before = objects.copy()
        at += timedelta(days=1)
        self.live[0].executescript("INSERT INTO messages VALUES ('b', 12, 'READ');")
        second = self.point(2)
        client.copy_object.side_effect = None
        with self.assertRaisesRegex(ValueError, 'expires before'):
            publish(second)
        self.assertEqual(state['state'], 'verify')
        client.copy_object.side_effect = renew
        self.assertEqual(publish(second), needed + second['bytes'])
        self.assertGreater(written['v2/2026-01-01.tar.gz.age'], at)
        self.assertGreater(written['v2/' + first['software']['name'] + differential.SUFFIX],
                           written['v2/2026-01-01.tar.gz.age'])
        self.assertEqual(publish(second), needed + second['bytes'])
        self.assertEqual(client.put_object.call_count, 3)
        self.assertEqual(client.copy_object.call_count, 3)
        self.assertTrue(before.items() <= objects.items())
        cloud = self.root / 'download'
        cloud.mkdir()
        for name, body in objects.items():
            (cloud / Path(name).name).write_bytes(body)
        self.recover(2, cloud)
        key = 'v2/2026-01-01.tar.gz.age'
        objects[key] = bytes(len(objects[key]))
        with self.assertRaisesRegex(ValueError, 'Unverified'):
            publish(second)
        client.delete_object.assert_not_called()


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
