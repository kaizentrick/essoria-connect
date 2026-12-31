"""Verified, idempotent off-site copy for the existing daily maintenance service."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import parsedate_to_datetime
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import smtplib
import ssl
import stat
import subprocess
import sys
import time

from backup import AgeRecipient, digest, private_json
from differential import POINT, SOFTWARE, SUFFIX, checked, create

ROOT = Path('/var/backups/essoria-connect')
DATA = Path('/var/lib/essoria-connect')
STATUS = DATA / 'maintenance/backup.json'
CONF = Path('/etc/essoria-recovery')
MAX_BYTES = 8_000_000_000
RESERVE = 2_000_000_000
STAGES = {
    'local': 'No se pudo crear y verificar la copia cifrada en el servidor.',
    'storage': 'Queda poco espacio en el servidor para crear una copia segura.',
    'access': 'No se pudo consultar el depósito de Cloudflare R2.',
    'budget': 'La carga se detuvo para proteger el margen de almacenamiento gratuito de R2.',
    'upload': 'No se pudo confirmar la carga de la copia en R2.',
    'verify': 'No se pudo verificar el contenido o el vencimiento de la copia en R2.',
    'service': 'El mantenimiento diario terminó antes de completar la verificación.',
}


def r2():
    import boto3
    from botocore.config import Config
    cfg = json.loads(subprocess.check_output(
        ['systemd-creds', 'decrypt', '--name=essoria-r2', str(CONF / 'r2.cred'), '-'],
        stderr=subprocess.DEVNULL))
    if not re.fullmatch('[0-9a-f]{32}', cfg['account']):
        raise ValueError('Invalid account')
    client = boto3.client(
        's3', endpoint_url='https://' + cfg['account'] + '.r2.cloudflarestorage.com',
        region_name='auto', aws_access_key_id=cfg['access'], aws_secret_access_key=cfg['secret'],
        config=Config(signature_version='s3v4', s3={'addressing_style': 'path'},
                      connect_timeout=8, read_timeout=120, retries={'mode': 'standard', 'total_max_attempts': 3}))
    # Ubuntu's botocore predates the IfNoneMatch argument. Sign the same header.
    def create_only(request, **_):
        request.headers['If-None-Match'] = '*'
    client.meta.events.register('before-sign.s3.PutObject', create_only)
    return client, cfg['bucket']


def local_copy(root, day, recipient):
    # Reuse the same verified file after a timeout or interrupted R2 handoff.
    existing = sorted(root.glob(day.replace('-', '') + 'T??????Z.tar.gz.age'))
    if not existing or (root / (day + SUFFIX)).exists():
        previous = (datetime.fromisoformat(day).date() - timedelta(days=1)).isoformat()
        receipt = create(AgeRecipient(recipient), day, previous)
        return root / (day + SUFFIX), receipt
    # A retry during rollout can still belong to the original single-object format.
    path = existing[0]
    receipt = private_json(root / (path.name.split('.')[0] + '.receipt.json'))
    if (path.parent != root or path.is_symlink() or not path.is_file()
            or receipt['archive'] != str(path) or receipt['recipient'] != recipient
            or not receipt['encrypted'] or not receipt['online_snapshot']
            or receipt['sqlite_integrity'] != 'ok' or receipt['foreign_keys'] != 'ok'
            or receipt['bytes'] != path.stat().st_size):
        raise ValueError('Invalid receipt')
    with path.open('rb') as src:
        if src.readline(64) != b'age-encryption.org/v1\n':
            raise ValueError('Invalid archive')
        src.seek(0)
        if digest(src) != receipt['sha256']:
            raise ValueError('Changed archive')
    return path, receipt


def inventory(client, bucket, planned):
    listing = client.list_objects_v2(Bucket=bucket, MaxKeys=128)
    objects = listing.get('Contents', [])
    if (listing.get('IsTruncated', True) or listing.get('KeyCount') != len(objects)
            or any(o.get('StorageClass') != 'STANDARD' for o in objects)
            or client.list_multipart_uploads(Bucket=bucket, MaxUploads=1).get('Uploads')):
        raise ValueError('Cannot establish storage usage')
    present = {o['Key'] for o in objects}
    total = sum(o['Size'] for o in objects)
    total += sum(ref['bytes'] for name, (_, ref) in planned.items() if name not in present)
    if total > MAX_BYTES or any(not 0 < ref['bytes'] <= 5_000_000_000 for _, ref in planned.values()):
        raise ValueError('Storage limit')
    return present, total


def check_download(client, bucket, name, receipt):
    obj = client.get_object(Bucket=bucket, Key=name)
    with closing(obj['Body']) as body:
        expiry = re.search(r'expiry-date="([^"]+)"', obj.get('Expiration', ''))
        if (obj['ContentLength'] != receipt['bytes'] or not expiry
                or not timedelta(days=26) <= parsedate_to_datetime(expiry[1]) - obj['LastModified'] <= timedelta(days=28)
                or digest(body) != receipt['sha256']):
            raise ValueError('Unverified object')
        return parsedate_to_datetime(expiry[1]), obj.get('ETag')


def publish(status, client, bucket, day, path, receipt):
    planned = {}
    if receipt.get('format') == 2:
        if receipt['name'] != day or not receipt['software'] or bool(receipt['base']) == ('index' in receipt):
            raise ValueError('Invalid recovery receipt')
        for ref, pattern in ((receipt['base'], POINT), (receipt['software'], SOFTWARE)):
            if ref:
                part = checked(path.parent, ref, pattern)
                planned['v2/' + part.name] = part, ref
        point = 'v2/' + path.name
    else:
        point = 'daily/' + day + SUFFIX
    planned[point] = path, receipt
    status['state'] = 'access'
    try:
        present, total = inventory(client, bucket, planned)
    except ValueError:
        status['state'] = 'budget'
        raise
    verified = {}
    for name, (part, ref) in planned.items():
        if name not in present:
            status['state'] = 'upload'
            with part.open('rb') as source:
                try:
                    client.put_object(Bucket=bucket, Key=name, Body=source,
                                      ContentType='application/octet-stream', StorageClass='STANDARD')
                except Exception:
                    # A lost acknowledgement may still mean the PUT committed.
                    verified[name] = check_download(client, bucket, name, ref)
                    continue
        status['state'] = 'verify'
        verified[name] = check_download(client, bucket, name, ref)
    status['state'] = 'verify'
    # Extending a full point also extends its need for the shared software.
    through = verified[point][0]
    for name, (expiry, etag) in verified.items():
        if name == point:
            continue
        part, ref = planned[name]
        if expiry < through:
            # Renew the identical ciphertext inside R2, only if it still has the verified ETag.
            if not etag:
                raise ValueError('Unverified dependency')
            client.copy_object(Bucket=bucket, Key=name, CopySource={'Bucket': bucket, 'Key': name},
                               CopySourceIfMatch=etag, MetadataDirective='REPLACE',
                               ContentType='application/octet-stream', Metadata={'needed-by': day})
            expiry, _ = check_download(client, bucket, name, ref)
            if expiry < through:
                raise ValueError('Dependency expires before recovery point')
        through = expiry
        # Local retention is also based on age. Never prune a referenced part first.
        os.utime(part, follow_symlinks=False)
        os.utime(part.parent / (ref['name'] + '.receipt.json'), follow_symlinks=False)
    return total


def save_status(status):
    # Expose only the status, never an exception, file name, recipient or object key.
    folder = os.open(STATUS.parent, os.O_DIRECTORY | os.O_NOFOLLOW)
    temp = '.backup-' + os.urandom(8).hex()
    try:
        meta = os.fstat(folder)
        if meta.st_uid != os.geteuid() or meta.st_mode & 0o022:
            raise ValueError('Unsafe status directory')
        fd = os.open(temp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=folder)
        try:
            with os.fdopen(fd, 'w') as out:
                json.dump(status, out)
                out.flush()
                os.fchmod(fd, 0o644)
                os.fsync(fd)
            os.replace(temp, STATUS.name, src_dir_fd=folder, dst_dir_fd=folder)
        except BaseException:
            os.unlink(temp, dir_fd=folder)
            raise
    finally:
        os.close(folder)


def run():
    day = datetime.now(timezone.utc).date().isoformat()
    status = {'state': 'local', 'at': int(time.time() * 1000)}
    try:
        settings = private_json(CONF / 'settings.json')
        status['state'] = 'storage'
        if shutil.disk_usage(ROOT).free < RESERVE + 600_000_000:
            raise OSError('Disk reserve')
        status['state'] = 'local'
        path, receipt = local_copy(ROOT, day, settings['recipient'])
        status['state'] = 'access'
        client, bucket = r2()
        used = publish(status, client, bucket, day, path, receipt)
        status.update(state='ok', at=int(time.time() * 1000), size=receipt['bytes'], used=used)
    except Exception:
        print('Essoria backup failed:', status['state'], file=sys.stderr)
    save_status(status)
    if status['state'] != 'ok':
        return 1
    print('Essoria backup verified:', status['size'], 'bytes;', status['used'], 'bytes in R2')
    return 0


def alert(address, stage):
    mail = private_json(DATA / 'providers/mail.json')
    letter = EmailMessage()
    letter['From'] = mail['user']
    letter['To'] = address
    letter['Subject'] = 'Essoria · Revisa el respaldo diario'
    when = datetime.now(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')
    letter.set_content(f'{when}\n\n{STAGES[stage]}\n\n'
                       'Revisa el estado en el dashboard de Essoria. Verifica el espacio, los permisos '
                       'y el servicio de respaldos antes de volver a intentarlo. '
                       'Conserva las copias anteriores.')
    with smtplib.SMTP_SSL('smtp.purelymail.com', 465, timeout=15,
                          context=ssl.create_default_context()) as smtp:
        smtp.login(mail['user'], mail['pass'])
        if smtp.send_message(letter):
            raise RuntimeError('Recipient not accepted')


def failed_service():
    if os.environ.get('SERVICE_RESULT') == 'success':
        return
    now = int(time.time() * 1000)
    try:
        with os.fdopen(os.open(STATUS, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)) as src:
            details = json.loads(src.read(512))
        if details['state'] not in STAGES or not 0 <= now - details['at'] < 1_800_000:
            raise ValueError('Missing failure status')
        status = {'state': details['state'], 'at': details['at']}
    except (OSError, ValueError, KeyError, TypeError):
        status = {'state': 'service', 'at': now}
    try:
        save_status(status)
    finally:
        alert(private_json(CONF / 'settings.json')['alert'], status['state'])


if __name__ == '__main__':
    os.umask(0o077)
    try:
        if sys.argv[1:] == ['notify-failure']:
            failed_service()
        elif not sys.argv[1:]:
            with (ROOT / '.daily.lock').open('a') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                sys.exit(run())
        else:
            sys.exit(2)
    except Exception:
        print('Essoria: daily backup or notification unavailable', file=sys.stderr)
        sys.exit(1)
