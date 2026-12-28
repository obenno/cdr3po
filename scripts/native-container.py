"""Pack or extract a native dry-run archive using the host's Python standard library."""
import io
import stat
import sys
import tarfile
import zipfile
from pathlib import Path


def pack(archive, stage):
    if archive.suffix == '.zip':
        with zipfile.ZipFile(archive, 'x', compression=zipfile.ZIP_DEFLATED) as out:
            for file in sorted(stage.rglob('*')):
                out.write(file, file.relative_to(stage.parent).as_posix())
    else:
        def normalize(entry):
            entry.uid = entry.gid = entry.mtime = 0
            entry.uname = entry.gname = ''
            return entry

        with tarfile.open(archive, 'x:gz', format=tarfile.USTAR_FORMAT) as out:
            out.add(stage, arcname=stage.name, filter=normalize)


def extract(destination, name, commands, documents):
    # Read the verified snapshot. Only write known paths after inspecting all members.
    data = io.BytesIO(sys.stdin.buffer.read())
    windows = commands[0].endswith('.exe')
    expected = {f'{name}/{file}': 0o755 for file in commands}
    expected.update({f'{name}/{file}': 0o644 for file in documents})
    directories = {
        f'{name}/{Path(file).parent.as_posix()}'
        for file in documents
        if Path(file).parent != Path('.')
    }
    if not windows:
        directories.add(name)
    files = {}
    with (zipfile.ZipFile(data) if windows else tarfile.open(fileobj=data, mode='r:gz')) as src:
        for member in src.infolist() if windows else src:
            if windows:
                path = member.filename.removesuffix('/')
                directory = member.is_dir()
                regular = stat.S_IFMT(member.external_attr >> 16) in (0, stat.S_IFREG)
            else:
                path = member.name
                directory = member.isdir()
                regular = member.isreg()
                if member.mode != (0o755 if directory else expected.get(path)):
                    raise ValueError('unexpected tar mode or member')
            if directory and path in directories:
                directories.remove(path)
            elif regular and not directory and path in expected and path not in files:
                files[path] = src.read(member) if windows else src.extractfile(member).read()
            else:
                raise ValueError('unexpected or duplicate member')
    if directories or files.keys() != expected.keys():
        raise ValueError('missing archive members')
    destination.mkdir()
    (destination / name).mkdir(parents=True)
    for path, content in files.items():
        file = destination / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(content)
        file.chmod(expected[path])


if __name__ == '__main__':
    if sys.argv[1] == 'pack':
        pack(Path(sys.argv[2]), Path(sys.argv[3]))
    elif sys.argv[1] == 'extract':
        extract(Path(sys.argv[2]), sys.argv[3], sys.argv[4:6], sys.argv[6:])
    else:
        sys.exit('Expected pack or extract')
