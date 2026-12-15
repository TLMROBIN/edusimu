#!/usr/bin/env python3
"""课件定点补丁工具：对课件成品 HTML 做可审计的字符串级修补。

背景：部分课件由第三方站点构建产出（体积大、已压缩），本地没有源码，
但巡检发现的适配问题必须在成品上修。直接手改 1.4MB 的压缩文件不可审计，
因此改用"补丁规格 + 精确锚点替换"的方式：每处替换都声明期望出现次数，
命中数不符立即失败，绝不盲改。

用法：
  python3 scripts/courseware_patch.py apply  --spec <spec.json> --target <file> [--out <file>] [--report <json>]
  python3 scripts/courseware_patch.py verify --spec <spec.json> --target <file>
  python3 scripts/courseware_patch.py status --spec <spec.json> --target <file>

退出码：0 = 补丁已应用或已存在；3 = 锚点不匹配（拒绝修改）；1 = 其他错误
"""

from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import sys
from pathlib import Path
from typing import Any, Dict, List


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


MIN_REPLACE_LENGTH = 24


def load_spec(path: Path) -> Dict[str, Any]:
    spec = json.loads(path.read_text(encoding="utf-8"))
    if not spec.get("replacements"):
        raise SystemExit(f"补丁规格缺少 replacements：{path}")
    for index, item in enumerate(spec["replacements"]):
        replace = item.get("replace", "")
        if len(replace) < MIN_REPLACE_LENGTH:
            raise SystemExit(
                f"补丁规格 {path} 第 {index + 1} 条替换内容过短（{len(replace)} < {MIN_REPLACE_LENGTH} 字符）："
                "过短的片段在课件里可能天然出现，会让'已打补丁'判定不可靠。"
            )
    return spec


def analyze(spec: Dict[str, Any], content: str) -> Dict[str, Any]:
    report: Dict[str, Any] = {"replacements": []}
    for index, item in enumerate(spec["replacements"]):
        find = item["find"]
        replace = item["replace"]
        expected = int(item.get("count", 1))
        found = content.count(find)
        replaced_present = content.count(replace) if replace else 0
        entry = {
            "index": index,
            "note": item.get("note", ""),
            "expected_count": expected,
            "actual_count": found,
            "replacement_present": replaced_present,
        }
        if found == expected:
            content = content.replace(find, replace)
            entry["status"] = "applied"
        elif found == 0 and replaced_present > 0:
            entry["status"] = "already_applied"
        else:
            entry["status"] = "mismatch"
        report["replacements"].append(entry)
    statuses = [e["status"] for e in report["replacements"]]
    report["has_mismatch"] = "mismatch" in statuses
    report["needs_patch"] = "applied" in statuses
    report["all_applied"] = all(s in ("applied", "already_applied") for s in statuses)
    report["result_content"] = content
    return report


def cmd_apply(args: argparse.Namespace) -> int:
    spec = load_spec(Path(args.spec))
    target = Path(args.target)
    if not target.is_file():
        raise SystemExit(f"找不到目标文件：{target}")
    original = target.read_text(encoding="utf-8")
    report = analyze(spec, original)
    result_content = report.pop("result_content")

    payload = {
        "spec": str(args.spec),
        "spec_id": spec.get("id"),
        "spec_name": spec.get("name"),
        "animation_id": spec.get("animation_id"),
        "feedback_ids": spec.get("feedback_ids", []),
        "target": str(target),
        "source_sha256": sha256_of(target),
        "needs_patch": report["needs_patch"],
        "replacements": report["replacements"],
    }

    if report["has_mismatch"]:
        payload["status"] = "refused"
        payload["reason"] = "锚点命中数与规格不一致，已拒绝修改目标文件"
        if args.report:
            Path(args.report).parent.mkdir(parents=True, exist_ok=True)
            Path(args.report).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 3

    if report["needs_patch"]:
        if args.dry_run:
            payload["status"] = "dry-run"
            payload["would_change"] = True
            print(json.dumps(payload, ensure_ascii=False, indent=2))
            return 3
        out_path = Path(args.out) if args.out else target
        out_path.parent.mkdir(parents=True, exist_ok=True)
        backup = None
        if out_path == target and args.backup:
            backup = target.with_suffix(target.suffix + ".bak")
            shutil.copy2(target, backup)
            payload["backup"] = str(backup)
        out_path.write_text(result_content, encoding="utf-8")
        payload["status"] = "patched"
        payload["result_sha256"] = sha256_of(out_path)
        payload["result_bytes"] = out_path.stat().st_size
    else:
        payload["status"] = "already-applied"
        payload["result_sha256"] = payload["source_sha256"]

    if args.report:
        Path(args.report).parent.mkdir(parents=True, exist_ok=True)
        Path(args.report).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def cmd_verify(args: argparse.Namespace) -> int:
    spec = load_spec(Path(args.spec))
    target = Path(args.target)
    if not target.is_file():
        raise SystemExit(f"找不到目标文件：{target}")
    content = target.read_text(encoding="utf-8")
    report = analyze(spec, content)
    report.pop("result_content")
    report["target"] = str(target)
    report["sha256"] = sha256_of(target)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["all_applied"] else 3


def cmd_status(args: argparse.Namespace) -> int:
    return cmd_verify(args)


def main() -> int:
    parser = argparse.ArgumentParser(description="课件定点补丁工具")
    sub = parser.add_subparsers(dest="command", required=True)

    for name, handler in (("apply", cmd_apply), ("verify", cmd_verify), ("status", cmd_status), ("analyze", cmd_verify)):
        p = sub.add_parser(name)
        p.add_argument("--spec", required=True)
        p.add_argument("--target", required=True)
        if name == "apply":
            p.add_argument("--out")
            p.add_argument("--report")
            p.add_argument("--backup", action="store_true")
            p.add_argument("--dry-run", action="store_true")
        p.set_defaults(func=handler)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
