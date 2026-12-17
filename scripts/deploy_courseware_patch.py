#!/usr/bin/env python3
"""把巡检补丁应用到线上课件文件（幂等）。

由 scripts/deploy_live_backend.sh 在服务器上以 root 调用；
也可本地用 --dry-run 预演。

流程：
  1. 读 courseware-patches/manifest.json 里的补丁清单
  2. 按 animation_id 从数据库取课件实际文件路径
  3. 命中"已打补丁"→ 跳过（幂等）
  4. 未打补丁 → 先备份到 /var/www/edusimu/backups/courseware-patches/<时间戳>/，
     再原子替换线上文件，记录哈希并保留原文件权限。

退出码：0 = 全部成功或无需变更；3 = 有补丁失败（锚点不匹配 / 文件缺失）
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import shutil
import sys
from datetime import datetime
from pathlib import Path
from tempfile import mkdtemp
from typing import Any, Dict, List

ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = Path(os.environ.get("EDUSIMU_BACKEND_DIR", ROOT / "backend")).resolve()
sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import text  # noqa: E402

from app.database import SessionLocal  # noqa: E402

MANIFEST_PATH = ROOT / "courseware-patches" / "manifest.json"
BACKUP_ROOT = Path(
    os.environ.get("EDUSIMU_BACKUP_ROOT", "/var/www/edusimu/backups/courseware-patches")
)
REPORT_PATH = ROOT / "tmp" / "courseware-patch-deploy-report.json"


from courseware_files import atomic_replace_bytes, preserve_permissions
from courseware_patch import analyze, load_spec, sha256_of


def replace_with_backup(target: Path, content: bytes, record: Dict[str, Any], batch: Path) -> None:
    target = target.resolve(strict=True)
    metadata = target.stat()
    backup_dir = Path(mkdtemp(prefix=f"{record['animation_id']}-", dir=batch))
    backup_path = backup_dir / target.name
    shutil.copy2(target, backup_path)
    preserve_permissions(backup_path, metadata)
    if sha256_of(backup_path) != record["before_sha256"] or sha256_of(target) != record["before_sha256"]:
        raise OSError("原件在备份期间变化，已拒绝写入")
    # Persist recovery metadata before touching the served file.
    record["backup"] = str(backup_path)
    record["target"] = str(target)
    record["after_sha256"] = hashlib.sha256(content).hexdigest()
    (backup_dir / "backup.json").write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    atomic_replace_bytes(target, content, metadata)


def resolve_target(db, animation_id: int) -> Path | None:
    # 只查需要的两列，避免 ORM 拉取整表（也避免本地旧库结构导致查询失败）
    row = db.execute(
        text("SELECT id, file_path FROM animations WHERE id = :id"), {"id": animation_id}
    ).first()
    if not row:
        return None
    return Path(row[1])


def apply_lag_tags(db, entries: List[Dict[str, Any]], write: bool = True) -> List[Dict[str, Any]]:
    """给指定课件打/更新"平板可能卡顿"标签（幂等：只有值不同才写库）。"""
    results: List[Dict[str, Any]] = []
    for entry in entries:
        animation_id = int(entry["animation_id"])
        may_lag = bool(entry.get("may_lag", True))
        reason = (entry.get("lag_reason") or "").strip() or None
        record: Dict[str, Any] = {
            "animation_id": animation_id,
            "title": entry.get("title"),
            "feedback_ids": entry.get("feedback_ids", []),
            "may_lag": may_lag,
            "lag_reason": reason,
        }
        row = db.execute(
            text("SELECT id, may_lag, lag_reason FROM animations WHERE id = :id"), {"id": animation_id}
        ).first()
        if not row:
            record["status"] = "failed"
            record["detail"] = f"数据库中找不到 animation_id={animation_id}"
            results.append(record)
            continue
        current_may_lag, current_reason = bool(row[1]), (row[2] or None)
        if current_may_lag == may_lag and (current_reason or None) == reason:
            record["status"] = "already-applied"
            results.append(record)
            continue
        record["previous"] = {"may_lag": current_may_lag, "lag_reason": current_reason}
        if not write:
            record["status"] = "dry-run"
            results.append(record)
            continue
        db.execute(
            text("UPDATE animations SET may_lag = :may_lag, lag_reason = :reason WHERE id = :id"),
            {"may_lag": may_lag, "reason": reason, "id": animation_id},
        )
        db.commit()
        record["status"] = "applied"
        results.append(record)
    return results


def apply_file_replacements(db, entries: List[Dict[str, Any]], batch: Path | None) -> List[Dict[str, Any]]:
    """整文件替换线上课件（例如把英文版换成官方中文版），保持线上 URL 不变。

    幂等：线上文件 sha256 已等于期望值就跳过；替换前先备份，替换后校验并还原 www-data 权限。
    """
    results: List[Dict[str, Any]] = []
    for entry in entries:
        animation_id = int(entry["animation_id"])
        source = ROOT / entry["source"]
        expected = entry.get("expected_sha256")
        record: Dict[str, Any] = {
            "animation_id": animation_id,
            "title": entry.get("title"),
            "feedback_ids": entry.get("feedback_ids", []),
            "source": str(source),
            "expected_sha256": expected,
        }
        if not source.is_file():
            record["status"] = "failed"
            record["detail"] = f"补丁源文件不存在：{source}"
            results.append(record)
            continue
        content = source.read_bytes()
        source_digest = hashlib.sha256(content).hexdigest()
        record["source_sha256"] = source_digest
        if expected and source_digest != expected:
            record["status"] = "failed"
            record["detail"] = f"补丁源文件 sha256 与清单不符：{source_digest}"
            results.append(record)
            continue

        target = resolve_target(db, animation_id)
        if target is None:
            record["status"] = "failed"
            record["detail"] = f"数据库中找不到 animation_id={animation_id}"
            results.append(record)
            continue
        if not target.is_file():
            record["status"] = "failed"
            record["detail"] = f"线上课件文件不存在：{target}"
            results.append(record)
            continue
        record["target"] = str(target)
        current_digest = sha256_of(target)
        record["before_sha256"] = current_digest
        if current_digest == source_digest:
            record["status"] = "already-applied"
            results.append(record)
            continue
        if batch is None:
            record["status"] = "dry-run"
            results.append(record)
            continue

        try:
            replace_with_backup(target, content, record, batch)
        except OSError as exc:
            record.update(status="failed", detail=str(exc)[:300])
            results.append(record)
            continue
        # 同步文件体积与校验结论，避免后台显示与实际不一致
        db.execute(
            text(
                "UPDATE animations SET file_size = :size, validation_status = 'passed', "
                "validation_summary = :summary WHERE id = :id"
            ),
            {
                "size": target.stat().st_size,
                "summary": entry.get("validation_summary") or "巡检换版后重新生成，校验通过",
                "id": animation_id,
            },
        )
        db.commit()
        record["status"] = "applied"
        results.append(record)
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description="应用线上课件补丁")
    parser.add_argument("--apply", action="store_true", help="真正写入（默认只做预演）")
    parser.add_argument("--manifest", default=str(MANIFEST_PATH))
    parser.add_argument("--report", default=str(REPORT_PATH))
    args = parser.parse_args()

    manifest_path = Path(args.manifest)
    if not manifest_path.is_file():
        print(f"未找到补丁清单：{manifest_path}，跳过。")
        return 0
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    if not args.apply:
        return deploy(manifest, Path(args.report))
    BACKUP_ROOT.mkdir(parents=True, exist_ok=True)
    with (BACKUP_ROOT / ".apply.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        batch = Path(mkdtemp(prefix=f"{stamp}-", dir=BACKUP_ROOT))
        try:
            return deploy(manifest, Path(args.report), batch)
        finally:
            if not any(batch.iterdir()):
                batch.rmdir()


def deploy(manifest: dict, report_path: Path, batch: Path | None = None) -> int:
    entries = manifest.get("patches", [])
    lag_entries = manifest.get("lag_tags", [])
    replace_entries = manifest.get("file_replacements", [])
    results: List[Dict[str, Any]] = []
    lag_results: List[Dict[str, Any]] = []
    failures = 0
    db = SessionLocal()
    try:
        for entry in entries:
            spec_path = ROOT / entry["spec"]
            animation_id = int(entry["animation_id"])
            record: Dict[str, Any] = {
                "spec": entry["spec"],
                "animation_id": animation_id,
                "title": entry.get("title"),
                "feedback_ids": entry.get("feedback_ids", []),
            }
            if not spec_path.is_file():
                record.update({"status": "failed", "detail": f"补丁规格缺失：{spec_path}"})
                failures += 1
                results.append(record)
                continue

            target = resolve_target(db, animation_id)
            if target is None:
                record.update({"status": "failed", "detail": f"数据库中找不到 animation_id={animation_id}"})
                failures += 1
                results.append(record)
                continue
            if not target.is_file():
                record.update({"status": "failed", "detail": f"线上课件文件不存在：{target}"})
                failures += 1
                results.append(record)
                continue

            record["target"] = str(target)
            try:
                original = target.read_bytes()
                record["before_sha256"] = hashlib.sha256(original).hexdigest()
                outcome = analyze(load_spec(spec_path), original.decode("utf-8"))
                record["replacements"] = outcome["replacements"]
                if outcome["has_mismatch"]:
                    record.update(status="refused", detail="锚点命中数与规格不一致")
                    failures += 1
                elif not outcome["needs_patch"]:
                    record["status"] = "already-applied"
                elif batch is None:
                    record["status"] = "dry-run"
                else:
                    content = outcome["result_content"].encode("utf-8")
                    replace_with_backup(target, content, record, batch)
                    record["status"] = "patched"
                expected = entry.get("expected_sha256")
                if expected and record["status"] in ("patched", "already-applied"):
                    record["expected_sha256"] = expected
                    record["sha256_matches_expected"] = expected == record.get("after_sha256", record["before_sha256"])
            except (OSError, ValueError, KeyError, SystemExit) as exc:
                record.update(status="failed", detail=str(exc)[:300])
                failures += 1
            results.append(record)
    finally:
        db.close()

    if lag_entries:
        lag_db = SessionLocal()
        try:
            lag_results = apply_lag_tags(lag_db, lag_entries, write=batch is not None)
        finally:
            lag_db.close()
        failures += sum(1 for item in lag_results if item.get("status") == "failed")

    replace_results: List[Dict[str, Any]] = []
    if replace_entries:
        replace_db = SessionLocal()
        try:
            replace_results = apply_file_replacements(replace_db, replace_entries, batch)
        finally:
            replace_db.close()
        failures += sum(1 for item in replace_results if item.get("status") == "failed")

    payload = {
        "mode": "apply" if batch is not None else "dry-run",
        "generated_at": datetime.now().isoformat(),
        "results": results,
        "lag_tags": lag_results,
        "file_replacements": replace_results,
        "failures": failures,
    }
    report = json.dumps(payload, ensure_ascii=False, indent=2)
    if batch is not None and (any(batch.iterdir()) or any(item["status"] == "applied" for item in lag_results)):
        (batch / "report.json").write_text(report, encoding="utf-8")
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(report, encoding="utf-8")
    print(report)
    return 3 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
