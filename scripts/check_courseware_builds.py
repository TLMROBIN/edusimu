#!/usr/bin/env python3
"""Rebuild lab lessons in a temporary tree and check both release copies."""

import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
SERIES = ("mech-lab-2027", "elec-lab-2027")


def main():
    mismatches = []
    with TemporaryDirectory(prefix="edusimu-courseware-") as workspace:
        for series in SERIES:
            source = ROOT / "courseware" / series
            build_dir = Path(workspace) / series
            shutil.copytree(source, build_dir, ignore=shutil.ignore_patterns("dist", "__pycache__"))
            subprocess.run([sys.executable, str(build_dir / "build.py"), "all"], check=True)
            outputs = {path.name: path.read_bytes() for path in (build_dir / "dist").glob("*.html")}
            for release in (source / "dist", ROOT / "frontend" / "public" / series):
                actual = {path.name: path.read_bytes() for path in release.glob("*.html")}
                for filename in sorted(actual.keys() | outputs.keys()):
                    if actual.get(filename) != outputs.get(filename):
                        mismatches.append((release / filename).relative_to(ROOT))
            print(f"{series}: checked {len(outputs)} lessons")

    for path in mismatches:
        print(f"Release artifact does not match the build: {path}", file=sys.stderr)
    return int(bool(mismatches))


if __name__ == "__main__":
    raise SystemExit(main())
