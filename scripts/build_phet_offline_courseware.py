#!/usr/bin/env python3
"""把 PhET 官方课件（可指定语言）加工成平台可发布的离线单文件版本。

用法：
  backend/venv/bin/python scripts/build_phet_offline_courseware.py \
      --source-file /tmp/membrane-transport_zh_CN.html --title "膜运输" --subject-id 6 \
      --out courseware-patches/membrane-transport-zh/membrane-transport_zh_CN.html

流程与平台导入链一致：sanitize_phet_html → process_courseware_upload（资源本地化 + 离线校验 + 落盘）
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "scripts"))

os.chdir(ROOT / "backend")

from app.routers.animations import process_courseware_upload  # noqa: E402

import import_phet_html  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="生成 PhET 离线课件")
    parser.add_argument("--source-file", required=True)
    parser.add_argument("--title", required=True)
    parser.add_argument("--subject-id", type=int, required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    raw = Path(args.source_file).read_bytes()
    sanitized = import_phet_html.sanitize_phet_html(raw, args.title)
    print(f"原始 {len(raw)} 字节 → 清洗后 {len(sanitized)} 字节")

    entry_path, size, status, summary, errors, warnings = process_courseware_upload(
        sanitized, Path(args.source_file).name, args.subject_id
    )
    print(f"校验状态：{status} ｜ {summary}")
    for item in errors:
        print(f"  错误：{item}")
    for item in warnings[:10]:
        print(f"  提醒：{item}")

    source = Path(entry_path)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(source.read_bytes())
    digest = hashlib.sha256(out.read_bytes()).hexdigest()
    payload = {
        "source_file": str(args.source_file),
        "title": args.title,
        "subject_id": args.subject_id,
        "out": str(out),
        "bytes": out.stat().st_size,
        "sha256": digest,
        "validation_status": status,
        "validation_summary": summary,
        "warnings": warnings,
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if status == "passed" else 3


if __name__ == "__main__":
    sys.exit(main())
