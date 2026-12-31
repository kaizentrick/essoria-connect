"""Self-contained daily state or one block difference against a full snapshot."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile

from backup import DATABASES, digest, installation, pack, private_json, snapshots, verify, version

BLOCK = 4096
SUFFIX = '.tar.gz.age'
POINT = r'\d{4}-\d{2}-\d{2}(?:T\d{6}Z)?'
SOFTWARE = r'software-[0-9a-f]{64}'


def checksum(path):
    with path.open('rb') as f:
        return digest(f)


def reference(receipt):
    return {key: receipt[key] for key in ('name', 'sha256', 'bytes')}


def checked(folder, ref, pattern):
    name = ref['name']
    if not re.fullmatch(pattern, name):
        raise ValueError('Invalid recovery reference')
    path = folder / (name + SUFFIX)
    if (path.is_symlink() or not path.is_file() or path.stat().st_size != ref['bytes']
            or checksum(path) != ref['sha256']):
        raise ValueError('Missing or changed recovery object')
    return path


def cached(root, name, public):
    receipt = private_json(root / (name + '.receipt.json'))
    if receipt['name'] != name or receipt['recipient'] != public or receipt['format'] != 2:
        raise ValueError('Incompatible local copy')
    checked(root, receipt, re.escape(name))
    return receipt


def seal(root, key, name, paths, files, required, receipt, validate, **options):
    archive = root / (name + SUFFIX)
    with tempfile.TemporaryDirectory(dir=root) as directory:
        temp = Path(directory)
        partial = temp / 'encrypted'
        expected, excluded = pack(key, partial, paths, files, **options)
        count = verify(key, partial, expected, excluded, required)
        validate()
        receipt.update(format=2, name=name, sha256=checksum(partial), bytes=partial.stat().st_size,
                       recipient=key.public, verified_entries=count)
        with (temp / 'receipt').open('x') as out:
            json.dump(receipt, out)
            out.flush()
            os.fsync(out.fileno())
        (temp / 'receipt').replace(root / (name + '.receipt.json'))
        os.link(partial, archive)
    return receipt


def software_id(paths, public):
    # Names are relative to the runtime, so an app-only release reuses the same package.
    h = hashlib.sha256(public.encode())
    for root, name in paths.items():
        for p in (root, *sorted(root.rglob('*'))):
            s = p.lstat()
            if stat.S_ISREG(s.st_mode):
                value = checksum(p)
            elif stat.S_ISLNK(s.st_mode):
                value = os.readlink(p)
                if Path(value).is_absolute() or not p.resolve(strict=True).is_relative_to(root):
                    raise ValueError('External software link')
            elif stat.S_ISDIR(s.st_mode):
                value = None
            else:
                raise ValueError('Unsupported software file')
            h.update(json.dumps([str(Path(name) / p.relative_to(root)), s.st_mode, s.st_uid,
                                 s.st_gid, value]).encode() + b'\n')
    return 'software-' + h.hexdigest()


def software_paths(release):
    paths = {release / 'bin/node': 'runtime/bin/node',
             release / 'node_modules': 'runtime/node_modules'}
    tunnel = release.parent.parent / 'bin/cloudflared'
    if tunnel.exists():
        paths[tunnel] = 'opt/essoria-connect/bin/cloudflared'
    if not (release / 'node_modules').is_dir() or any(p.is_symlink() for p in paths):
        raise ValueError('Missing or redirected runtime')
    return paths


def make_pages(source, output, index=None):
    # A full snapshot leaves only 32 bytes per block locally. Never store a plaintext base.
    with source.open('rb') as db, output.open('xb') as out:
        i = 0
        while data := db.read(BLOCK):
            fingerprint = hashlib.sha256(data).digest()
            if index is None:
                out.write(fingerprint)
            elif fingerprint != index.read(32):
                out.write(i.to_bytes(4, 'big'))
                out.write(data)
            i += 1


def baseline(root, previous, public, software):
    if not previous:
        return None
    try:
        full = cached(root, previous, public)
        if (not full['base'] and full['software'] == software
                and full['index'] == checksum(root / '.pages')):
            return reference(full)
    except (KeyError, ValueError, OSError):
        pass
    return None


def create(key, name, previous, base=Path('/'), memory=Path('/dev/shm')):
    if not re.fullmatch(POINT, name) or (previous and not re.fullmatch(POINT, previous)):
        raise ValueError('Invalid point')
    root = base / 'var/backups/essoria-connect'
    with (root / '.backup.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if (root / (name + SUFFIX)).exists():
            return cached(root, name, key.public)
        data, current, release, paths, required = installation(base)
        if not current.is_symlink() or release.parent != current.parent / 'releases':
            raise ValueError('Unexpected installation layout')
        before = [version(p) for p in required]
        software = software_paths(release)
        package = software_id(software, key.public)

        def stable():
            if (current.resolve(strict=True) != release or before != [version(p) for p in required]
                    or package != software_id(software, key.public)):
                raise RuntimeError('Installation changed during backup')

        if (root / (package + SUFFIX)).exists():
            bundle = cached(root, package, key.public)
        else:
            binaries = [v for p, v in software.items() if p.is_file()]
            bundle = seal(root, key, package, software, {}, binaries, {}, stable)
        package_ref = reference(bundle)
        full = baseline(root, previous, key.public, package_ref)
        with snapshots(data, memory) as files:
            wa = data / DATABASES[0]
            snapshot = files[wa]
            size = snapshot.stat().st_size
            databases = {p.name: checksum(f) for p, f in files.items()}
            pages = snapshot.with_suffix('.pages')
            if full and shutil.disk_usage(memory).free > size + 32 * 1024**2:
                with (root / '.pages').open('rb') as index:
                    make_pages(snapshot, pages, index)
                if pages.stat().st_size < size:
                    files[wa] = pages
                else:
                    full = None
            else:
                full = None
            receipt = {'base': full, 'software': package_ref, 'release': release.name}
            if not full:
                with tempfile.TemporaryDirectory(dir=root) as tmp:
                    index = Path(tmp) / 'index'
                    make_pages(snapshot, index)
                    receipt['index'] = checksum(index)
                    index.replace(root / '.pages')
            manifest = dict(receipt, format=2, name=name, databases=databases, size=size,
                            required=[str(p.relative_to(base)) for p in required])
            return seal(root, key, name, {p: str(p.relative_to(base)) for p in paths if p != current},
                        files, [p.relative_to(base) for p in required if p not in software], receipt,
                        stable, base=base, omit=software, manifest=manifest)
