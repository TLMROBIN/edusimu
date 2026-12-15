#!/usr/bin/env python3
"""把巡检补丁应用到线上课件文件（幂等）。

由 scripts/remote_deploy_bundle.sh 在服务器上以 root 调用；
也可本地用 --dry-run 预演。

流程：
  1. 读 courseware-patches/manifest.json 里的补丁清单
  2. 按 animation_id 从数据库取课件实际文件路径
  3. 命中"已打补丁"→ 跳过（幂等）
  4. 未打补丁 → 先备份到 /var/www/edusimu/backups/courseware-patches/<时间戳>/，
     再按补丁规格做定点替换，校验锚点、校验结果 sha256，权限还原为 www-data:www-data 0644

退出码：0 = 全部成功或无需变更；3 = 有补丁失败（锚点不匹配 / 文件缺失）
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from datetime import datetime
from pathlib import Path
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


def sha256_of(path: Path) -> str:
    import hashlib

    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def own_for_web(path: Path) -> None:
    import pwd

    try:
        account = pwd.getpwnam("www-data")
    except KeyError:
        return
    os.chown(path, account.pw_uid, account.pw_gid)


def apply_spec(spec_path: Path, target: Path) -> Dict[str, Any]:
    """调用 courseware_patch.py 的 apply 逻辑（避免重复实现，保证行为一致）。"""
    sys.path.insert(0, str(ROOT / "scripts"))
    from courseware_patch import analyze, load_spec  # type: ignore

    spec = load_spec(spec_path)
    original = target.read_text(encoding="utf-8")
    report = analyze(spec, original)
    result_content = report.pop("result_content")
    report["has_mismatch"] = report.get("has_mismatch", False)
    if report["has_mismatch"]:
        return {"status": "refused", "detail": "锚点命中数与规格不一致", "replacements": report["replacements"]}
    if not report["needs_patch"]:
        return {"status": "already-applied", "replacements": report["replacements"]}
    target.write_text(result_content, encoding="utf-8")
    return {"status": "patched", "replacements": report["replacements"]}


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


def apply_file_replacements(db, entries: List[Dict[str, Any]], write: bool = True) -> List[Dict[str, Any]]:
    """整文件替换线上课件（例如把英文版换成官方中文版），保持线上 URL 不变。

    幂等：线上文件 sha256 已等于期望值就跳过；替换前先备份，替换后校验并还原 www-data 权限。
    """
    import hashlib
    import shutil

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
        source_digest = hashlib.sha256(source.read_bytes()).hexdigest()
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
        current_digest = hashlib.sha256(target.read_bytes()).hexdigest()
        record["before_sha256"] = current_digest
        if current_digest == source_digest:
            record["status"] = "already-applied"
            results.append(record)
            continue
        if not write:
            record["status"] = "dry-run"
            results.append(record)
            continue

        backup_dir = BACKUP_ROOT / datetime.now().strftime("%Y%m%d-%H%M%S")
        backup_dir.mkdir(parents=True, exist_ok=True)
        backup_path = backup_dir / f"{animation_id}-{target.name}"
        shutil.copy2(target, backup_path)
        record["backup"] = str(backup_path)

        shutil.copyfile(source, target)
        own_for_web(target)
        os.chmod(target, 0o644)
        after_digest = hashlib.sha256(target.read_bytes()).hexdigest()
        record["after_sha256"] = after_digest
        if after_digest != source_digest:
            record["status"] = "failed"
            record["detail"] = "替换后 sha256 校验失败"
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
    entries: List[Dict[str, Any]] = manifest.get("patches", [])
    lag_entries: List[Dict[str, Any]] = manifest.get("lag_tags", [])
    replace_entries: List[Dict[str, Any]] = manifest.get("file_replacements", [])

    results: List[Dict[str, Any]] = []
    lag_results: List[Dict[str, Any]] = []
    failures = 0
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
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
            record["before_sha256"] = sha256_of(target)

            if not args.apply:
                record["status"] = "dry-run"
                results.append(record)
                continue

            # 备份必须发生在 apply_spec 之前：apply_spec 会就地改写目标文件，
            # 先改后拷贝会把「补丁后的文件」当成备份存下来，回滚时还原不回原版。
            backup_dir = BACKUP_ROOT / stamp
            backup_dir.mkdir(parents=True, exist_ok=True)
            backup_path = backup_dir / target.name
            shutil.copy2(target, backup_path)

            try:
                outcome = apply_spec(spec_path, target)
            except Exception as exc:  # noqa: BLE001 - 记录并继续处理其它补丁
                record.update({"status": "failed", "detail": str(exc)[:300], "backup": str(backup_path)})
                failures += 1
                results.append(record)
                continue

            record["status"] = outcome["status"]
            record["replacements"] = outcome.get("replacements", [])
            if outcome["status"] == "patched":
                record["backup"] = str(backup_path)
                own_for_web(target)
                os.chmod(target, 0o644)
                record["after_sha256"] = sha256_of(target)
                expected = entry.get("expected_sha256")
                if expected:
                    record["expected_sha256"] = expected
                    record["sha256_matches_expected"] = expected == record["after_sha256"]
            else:
                # 目标文件没有被改动（already-applied），这份备份是多余的，直接清掉
                try:
                    backup_path.unlink()
                except OSError:
                    pass
            results.append(record)
    finally:
        db.close()

    if lag_entries:
        lag_db = SessionLocal()
        try:
            lag_results = apply_lag_tags(lag_db, lag_entries, write=args.apply)
        finally:
            lag_db.close()
        failures += sum(1 for item in lag_results if item.get("status") == "failed")

    replace_results: List[Dict[str, Any]] = []
    if replace_entries:
        replace_db = SessionLocal()
        try:
            replace_results = apply_file_replacements(replace_db, replace_entries, write=args.apply)
        finally:
            replace_db.close()
        failures += sum(1 for item in replace_results if item.get("status") == "failed")

    payload = {
        "mode": "apply" if args.apply else "dry-run",
        "generated_at": datetime.now().isoformat(),
        "results": results,
        "lag_tags": lag_results,
        "file_replacements": replace_results,
        "failures": failures,
    }
    report_path = Path(args.report)
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 3 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
