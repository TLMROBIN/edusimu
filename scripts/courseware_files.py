"""Preserve file metadata when publishing courseware assets by atomic replacement."""

import os
import stat
from pathlib import Path
from tempfile import NamedTemporaryFile


def preserve_permissions(path: Path, original: os.stat_result) -> None:
    current = path.stat()
    if (current.st_uid, current.st_gid) != (original.st_uid, original.st_gid):
        os.chown(path, original.st_uid, original.st_gid)
    path.chmod(stat.S_IMODE(original.st_mode))


def atomic_replace_bytes(target: Path, content: bytes, metadata=None, *, prepare_new=None) -> None:
    with NamedTemporaryFile(dir=target.parent, prefix=f".{target.name}.", delete=False) as handle:
        temp = Path(handle.name)
        try:
            handle.write(content)
            handle.flush()
            if metadata is not None:
                preserve_permissions(temp, metadata)
            elif prepare_new is not None:
                prepare_new(temp)
            os.fsync(handle.fileno())
            handle.close()
            temp.replace(target)
        finally:
            temp.unlink(missing_ok=True)
