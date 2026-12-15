#!/usr/bin/env python3
"""课件反馈巡检工具：读取线上反馈、生成巡检工单、回写处理状态。

用法示例：
  python3 scripts/feedback_inspection.py fetch                # 拉取工单（新提交 + 存量未处理）
  python3 scripts/feedback_inspection.py fetch --new-only     # 只拉上次运行后的新提交
  python3 scripts/feedback_inspection.py summary              # 课件维度聚合统计
  python3 scripts/feedback_inspection.py reply 12 --status resolved --reply "已修复…"
  python3 scripts/feedback_inspection.py state --show         # 查看巡检状态
  python3 scripts/feedback_inspection.py state --advance      # 记录本次运行时间

凭证读取顺序：环境变量 EDUSIMU_AGENT_KEY → ~/.config/edusimu/agent_key
服务地址：环境变量 EDUSIMU_BASE_URL → http://10.50.159.62:3003
巡检状态：~/.local/state/edusimu/feedback-inspection.json
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import os
import shlex
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

BASE_URL = os.environ.get("EDUSIMU_BASE_URL", "http://10.50.159.62:3003").rstrip("/")
AGENT_KEY_PATHS = [
    Path(os.environ.get("EDUSIMU_AGENT_KEY_FILE", "")) if os.environ.get("EDUSIMU_AGENT_KEY_FILE") else None,
    Path.home() / ".config" / "edusimu" / "agent_key",
]
STATE_PATH = Path(
    os.environ.get(
        "EDUSIMU_FEEDBACK_STATE",
        str(Path.home() / ".local" / "state" / "edusimu" / "feedback-inspection.json"),
    )
)
DEFAULT_OUT_DIR = Path("tmp/feedback-inspection")
CN_TZ = timezone(timedelta(hours=8))


def now_cn() -> datetime:
    return datetime.now(CN_TZ)


def parse_iso(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    text = value.strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def load_agent_key() -> str:
    env_key = (os.environ.get("EDUSIMU_AGENT_KEY") or "").strip()
    if env_key:
        return env_key
    for path in AGENT_KEY_PATHS:
        if path and path.is_file():
            key = path.read_text(encoding="utf-8").strip()
            if key:
                return key
    raise SystemExit(
        "未找到 Agent API Key：请设置环境变量 EDUSIMU_AGENT_KEY，"
        "或把明文写入 ~/.config/edusimu/agent_key（建议权限 600）。"
    )


def _direct_opener() -> urllib.request.OpenerDirector:
    """内网地址直连，绕过环境变量里的 http_proxy。

    urllib 的 proxy_bypass 不认 NO_PROXY 里的 CIDR 写法（10.50.0.0/16），
    宿主机设了 http_proxy 时内网请求会被丢给本地代理并超时。
    """
    host = urllib.parse.urlsplit(BASE_URL).hostname or ""
    try:
        is_internal = ipaddress.ip_address(host).is_private or ipaddress.ip_address(host).is_loopback
    except ValueError:
        is_internal = host in {"localhost", "127.0.0.1", "::1"}
    if is_internal:
        return urllib.request.build_opener(urllib.request.ProxyHandler({}))
    return urllib.request.build_opener()


def request_json(path: str, params: Optional[Dict[str, Any]] = None, method: str = "GET", body: Optional[dict] = None) -> Any:
    url = f"{BASE_URL}{path}"
    if params:
        query = {k: v for k, v in params.items() if v is not None}
        if query:
            url = f"{url}?{urllib.parse.urlencode(query)}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "X-Agent-Api-Key": load_agent_key(),
            "Accept": "application/json",
            **({"Content-Type": "application/json"} if data else {}),
        },
    )
    try:
        with _direct_opener().open(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:  # pragma: no cover - 网络异常分支
        detail = exc.read().decode("utf-8", errors="replace")[:500]
        raise SystemExit(f"接口 {method} {url} 返回 HTTP {exc.code}: {detail}")
    except urllib.error.URLError as exc:  # pragma: no cover - 网络异常分支
        raise SystemExit(f"无法连接 {url}：{exc.reason}（服务器是否可达？）")
    except (TimeoutError, OSError) as exc:  # pragma: no cover - 读超时等网络异常
        raise SystemExit(f"访问 {url} 超时或网络中断：{exc}")


def load_state() -> Dict[str, Any]:
    if STATE_PATH.is_file():
        try:
            return json.loads(STATE_PATH.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            return {}
    return {}


def save_state(state: Dict[str, Any]) -> None:
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")


def fetch_page(params: Dict[str, Any]) -> Dict[str, Any]:
    payload = request_json("/api/agent/feedback", params)
    return payload


def collect_feedback(
    created_since: Optional[str] = None,
    statuses: Optional[str] = "open,in_progress",
    page_size: int = 200,
    max_pages: int = 20,
) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    seen: set = set()
    page = 1
    while page <= max_pages:
        payload = fetch_page(
            {
                "page": page,
                "page_size": page_size,
                "sort": "oldest",
                "created_since": created_since,
                "status": statuses,
            }
        )
        batch = payload.get("items", [])
        for item in batch:
            if item["id"] not in seen:
                seen.add(item["id"])
                items.append(item)
        if not payload.get("has_more"):
            break
        page += 1
    return items


def group_by_animation(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    groups: Dict[int, Dict[str, Any]] = {}
    for item in items:
        anim = item.get("animation") or {}
        key = anim.get("id") or item.get("animation_id")
        group = groups.setdefault(
            key,
            {
                "animation_id": key,
                "title": anim.get("title"),
                "subject": anim.get("subject_name"),
                "textbook_path": anim.get("textbook_path"),
                "file_path": anim.get("file_path"),
                "file_url": anim.get("file_url"),
                "is_published": anim.get("is_published"),
                "feedback_ids": [],
                "categories": {},
                "submitters": [],
                "created_at_min": None,
                "created_at_max": None,
                "contents": [],
            },
        )
        group["feedback_ids"].append(item["id"])
        category = item.get("category_label") or item.get("category") or "未分类"
        group["categories"][category] = group["categories"].get(category, 0) + 1
        submitter = item.get("submitter") or {}
        who = submitter.get("display_name") or submitter.get("username") or "匿名"
        group["submitters"].append(f"{who}({submitter.get('class_name') or '无班级'})")
        created = item.get("created_at")
        if created:
            group["created_at_min"] = min(group["created_at_min"] or created, created)
            group["created_at_max"] = max(group["created_at_max"] or created, created)
        group["contents"].append(
            {
                "id": item["id"],
                "content": item.get("content"),
                "status": item.get("status"),
                "status_label": item.get("status_label"),
                "category": item.get("category"),
                "category_label": item.get("category_label"),
                "device_info": item.get("device_info"),
                "created_at": created,
                "reply": item.get("reply"),
                "submitter": who,
            }
        )
    ordered = sorted(groups.values(), key=lambda g: (-len(g["feedback_ids"]), g["title"] or ""))
    for group in ordered:
        group["feedback_count"] = len(group["feedback_ids"])
        group["submitters"] = sorted(set(group["submitters"]))
    return ordered


def render_worklist_markdown(worklist: Dict[str, Any]) -> str:
    backlog = worklist.get("backlog_feedback_ids") or []
    lines = [
        "# 课件反馈巡检工单",
        "",
        f"- 生成时间：{worklist['generated_at']}",
        f"- 新提交（{worklist['created_since'] or '不限'} 之后）：{len(worklist['new_feedback_ids'])} 条",
        f"- 存量未处理（open/in_progress，不受时间窗口限制）：{len(backlog)} 条",
        f"- 巡检范围合计：{worklist['total_feedbacks']} 条，覆盖 {worklist['courseware_count']} 份课件",
        f"- 涉及课件目录：{worklist['courseware_without_feedback']} 份零反馈课件（仅统计参考）",
        "",
    ]
    for group in worklist["groups"]:
        lines.append(f"## {group['title']}（animation_id={group['animation_id']}，{group['feedback_count']} 条）")
        lines.append(f"- 学科：{group.get('subject') or '未标注'} ｜ 教材位置：{group.get('textbook_path') or '未标注'}")
        lines.append(f"- 线上文件：`{group.get('file_path') or '未标注'}`")
        lines.append(f"- 类型分布：{group['categories']}")
        lines.append(f"- 提交人：{'、'.join(group['submitters'])}")
        lines.append(f"- 最早/最晚提交：{group.get('created_at_min')} / {group.get('created_at_max')}")
        lines.append("")
        for row in group["contents"]:
            lines.append(
                f"- #{row['id']} [{row['category_label']}/{row['status_label']}] {row['content']}"
                f"（{row['submitter']}，{row['device_info'] or '设备未知'}，{row['created_at']}）"
            )
        lines.append("")
    return "\n".join(lines)


def cmd_fetch(args: argparse.Namespace) -> int:
    state = load_state()
    cutoff = args.since
    if cutoff is None:
        # 未显式指定 --since 时，一律回落到上次巡检时间（--new-only 也需要它来界定"新提交"）
        cutoff = state.get("last_run_at")

    if args.new_only:
        # 只看新提交：窗口内新建的全部反馈，不加状态过滤
        items = collect_feedback(created_since=cutoff, statuses=None, page_size=args.page_size)
        backlog_ids: List[int] = []
        new_ids = [item["id"] for item in items]
    else:
        # 存量：所有仍处于 open/in_progress 的反馈，**不受创建时间窗口限制**
        # （runbook 定义的巡检范围＝新提交 ＋ 全部未处理存量；只按时间窗口取会漏掉
        #   上轮遗留、创建时间早于 last_run_at 的未处理反馈）
        backlog = collect_feedback(created_since=None, statuses=args.status, page_size=args.page_size)
        # 新增：窗口内新建的反馈，状态不限，避免"新建但已被别处处理"的记录被漏掉
        fresh: List[Dict[str, Any]] = []
        if cutoff:
            fresh = collect_feedback(
                created_since=cutoff,
                statuses=f"{args.status},resolved,closed",
                page_size=args.page_size,
            )
        merged: Dict[int, Dict[str, Any]] = {}
        for item in backlog + fresh:
            merged.setdefault(item["id"], item)
        items = list(merged.values())
        items.sort(key=lambda it: (it.get("created_at") or "", it.get("id") or 0))
        backlog_ids = [item["id"] for item in backlog]
        new_ids = []
        if cutoff:
            c = parse_iso(cutoff)
            for item in items:
                created = parse_iso(item.get("created_at"))
                if created and c and created >= c:
                    new_ids.append(item["id"])

    groups = group_by_animation(items)
    worklist = {
        "generated_at": now_cn().isoformat(),
        "base_url": BASE_URL,
        "created_since": cutoff,
        "total_feedbacks": len(items),
        "new_feedback_ids": new_ids,
        "backlog_feedback_ids": backlog_ids,
        "groups": groups,
    }
    summary = request_json("/api/agent/feedback/summary", {"only_open": True, "limit": 200})
    worklist["courseware_count"] = summary.get("courseware_count")
    worklist["courseware_without_feedback"] = summary.get("courseware_without_feedback")
    worklist["summary_totals"] = summary.get("summary")
    worklist["latest_feedback_at"] = summary.get("latest_feedback_at")

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    json_path = out_dir / "worklist.json"
    md_path = out_dir / "worklist.md"
    json_path.write_text(json.dumps(worklist, ensure_ascii=False, indent=2), encoding="utf-8")
    md_path.write_text(render_worklist_markdown(worklist), encoding="utf-8")
    print(f"共 {len(items)} 条反馈，覆盖 {len(groups)} 份课件；工单已写入 {json_path} 与 {md_path}")
    for group in groups:
        print(f"  - #{group['animation_id']} {group['title']}：{group['feedback_count']} 条")
    return 0


def cmd_summary(args: argparse.Namespace) -> int:
    payload = request_json(
        "/api/agent/feedback/summary",
        {"only_open": args.only_open, "limit": args.limit, "subject_name": args.subject_name},
    )
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def cmd_reply(args: argparse.Namespace) -> int:
    body: Dict[str, Any] = {}
    if args.status:
        body["status"] = args.status
    if args.reply:
        body["reply"] = args.reply
    if not body:
        raise SystemExit("reply 需要 --status 或 --reply 至少一项")
    payload = request_json(f"/api/agent/feedback/{args.feedback_id}", method="PATCH", body=body)
    print(json.dumps({k: payload.get(k) for k in ("id", "status", "status_label", "reply", "updated_at")}, ensure_ascii=False, indent=2))
    return 0


def remote_sha256(user: str, host: str, remote_path: str) -> tuple[str, str]:
    """返回 (线上文件 sha256, 错误信息)；任一为空都表示没能取到。"""
    command = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", f"{user}@{host}",
               f"sha256sum {shlex.quote(remote_path)}"]
    try:
        output = subprocess.run(command, capture_output=True, text=True, timeout=30)
    except Exception as exc:  # noqa: BLE001 - 网络异常不应中断整轮巡检
        return "", str(exc)[:200]
    digest = output.stdout.split()[0] if output.stdout.strip() else ""
    if not digest:
        return "", (output.stderr or "ssh 未返回 sha256").strip()[:200]
    return digest, ""


DEPLOY_REPORT_RELPATH = "/home/yub/文档/trae_projects/edusimu-gitee-release/tmp/courseware-patch-deploy-report.json"


def fetch_deploy_report(user: str, host: str) -> Optional[Dict[str, Any]]:
    """读取服务器上的补丁部署报告（发布脚本写库时的 lag_tags 比对结果在里面）。"""
    command = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", f"{user}@{host}",
               f"cat {shlex.quote(DEPLOY_REPORT_RELPATH)} 2>/dev/null"]
    try:
        output = subprocess.run(command, capture_output=True, text=True, timeout=30)
    except Exception:  # noqa: BLE001 - 取不到就当作没有报告
        return None
    text = output.stdout.strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


def cmd_patch_status(args: argparse.Namespace) -> int:
    """检查 courseware-patches/manifest.json 里的补丁是否已经上线（线上文件 sha256 与期望值一致）。"""
    manifest_path = Path(args.manifest)
    if not manifest_path.is_file():
        print(f"未找到补丁清单：{manifest_path}")
        return 0
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    entries = manifest.get("patches", [])

    summary = request_json("/api/agent/feedback/summary", {"limit": 200})
    paths_by_animation: Dict[int, str] = {}
    for item in summary.get("items", []):
        animation = item.get("animation") or {}
        if animation.get("id"):
            paths_by_animation[int(animation["id"])] = animation.get("file_path") or ""

    host = os.environ.get("EDUSIMU_SSH_HOST", "10.50.159.62")
    user = os.environ.get("EDUSIMU_SSH_USER", "yub")

    results = []
    for entry in entries:
        animation_id = int(entry["animation_id"])
        remote_path = paths_by_animation.get(animation_id, "")
        record: Dict[str, Any] = {
            "animation_id": animation_id,
            "title": entry.get("title"),
            "feedback_ids": entry.get("feedback_ids", []),
            "expected_sha256": entry.get("expected_sha256"),
            "remote_path": remote_path,
        }
        if not remote_path:
            record["status"] = "unknown-target"
            results.append(record)
            continue
        digest, err = remote_sha256(user, host, remote_path)
        if err:
            record.update({"status": "ssh-failed", "detail": err})
            results.append(record)
            continue
        record["live_sha256"] = digest
        record["live"] = bool(digest) and digest == entry.get("expected_sha256")
        record["status"] = "live" if record["live"] else "not-live-yet"
        results.append(record)

    payload = {"checked_at": now_cn().isoformat(), "patches": results}

    # ---- file_replacements：整文件换版，比对线上文件 sha256 与 expected_sha256 ----
    replace_results = []
    for entry in manifest.get("file_replacements", []):
        animation_id = int(entry["animation_id"])
        remote_path = paths_by_animation.get(animation_id, "")
        record: Dict[str, Any] = {
            "animation_id": animation_id,
            "title": entry.get("title"),
            "feedback_ids": entry.get("feedback_ids", []),
            "expected_sha256": entry.get("expected_sha256"),
            "remote_path": remote_path,
        }
        if not remote_path:
            record["status"] = "unknown-target"
            replace_results.append(record)
            continue
        digest, err = remote_sha256(user, host, remote_path)
        if err:
            record.update({"status": "ssh-failed", "detail": err})
            replace_results.append(record)
            continue
        record["live_sha256"] = digest
        record["live"] = bool(digest) and digest == entry.get("expected_sha256")
        record["status"] = "live" if record["live"] else "not-live-yet"
        replace_results.append(record)
    payload["file_replacements"] = replace_results

    # ---- lag_tags：卡顿标签要跟库里 may_lag/lag_reason 完全一致才算已应用 ----
    # 巡检账号读不到生产库（.env 不可读），库内比对由发布脚本在部署时完成并写进部署报告；
    # 这里直接读服务器上的部署报告，把上次部署时做过的比对结果取回来。
    lag_results = []
    deploy_report = fetch_deploy_report(user, host)
    for entry in manifest.get("lag_tags", []):
        animation_id = int(entry["animation_id"])
        record: Dict[str, Any] = {
            "animation_id": animation_id,
            "title": entry.get("title"),
            "feedback_ids": entry.get("feedback_ids", []),
            "may_lag": entry.get("may_lag"),
            "lag_reason": entry.get("lag_reason"),
        }
        applied = None
        for item in (deploy_report or {}).get("lag_tags", []):
            if int(item.get("animation_id", -1)) == animation_id:
                applied = item
                break
        if applied is None:
            record["status"] = "not-verified"
            record["detail"] = "服务器部署报告里没有这条标签的记录，需等下一次发布时由发布脚本写库并比对"
        else:
            same = (
                bool(applied.get("may_lag")) == bool(entry.get("may_lag"))
                and (applied.get("lag_reason") or None) == ((entry.get("lag_reason") or "").strip() or None)
            )
            record["deploy_status"] = applied.get("status")
            record["db_matches_manifest"] = same
            # 发布脚本写库成功（applied）本身就是上线；already-applied 只是重跑时的幂等状态
            record["live"] = same and applied.get("status") in ("already-applied", "applied")
            record["status"] = "live" if record["live"] else "not-live-yet"
        lag_results.append(record)
    payload["lag_tags"] = lag_results
    if deploy_report:
        payload["deploy_report_generated_at"] = deploy_report.get("generated_at")

    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def cmd_apply_pending(args: argparse.Namespace) -> int:
    """按回写清单批量回写反馈（幂等：状态与回复都已一致则跳过）。"""
    path = Path(args.file)
    if not path.is_file():
        raise SystemExit(f"找不到回写清单：{path}")
    payload = json.loads(path.read_text(encoding="utf-8"))
    items = payload.get("items", [])
    if not items:
        raise SystemExit(f"回写清单为空：{path}")

    current = {
        item["id"]: item
        for item in request_json("/api/agent/feedback", {"page_size": 200}).get("items", [])
    }
    updated, skipped, failed = [], [], []
    for entry in items:
        fid = int(entry["id"])
        status = entry["status"]
        reply = (entry.get("reply") or "").strip()
        existing = current.get(fid)
        if not existing:
            failed.append({"id": fid, "error": "线上找不到该反馈"})
            continue
        if existing.get("status") == status and (existing.get("reply") or "").strip() == reply:
            skipped.append(fid)
            continue
        try:
            body: Dict[str, Any] = {"status": status}
            if reply:
                body["reply"] = reply
            result = request_json(f"/api/agent/feedback/{fid}", method="PATCH", body=body)
            updated.append({"id": fid, "status": result.get("status"), "reply": result.get("reply")})
        except SystemExit as exc:
            failed.append({"id": fid, "error": str(exc)[:200]})
    report = {
        "file": str(path),
        "updated": updated,
        "skipped": skipped,
        "failed": failed,
        "summary": {"updated": len(updated), "skipped": len(skipped), "failed": len(failed)},
    }
    if args.report:
        Path(args.report).parent.mkdir(parents=True, exist_ok=True)
        Path(args.report).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 1 if failed else 0


def cmd_state(args: argparse.Namespace) -> int:
    state = load_state()
    if args.advance:
        stamp = now_cn().isoformat()
        state.setdefault("runs", [])
        state["runs"] = (state.get("runs", []) + [{"at": stamp}])[-52:]
        state["last_run_at"] = stamp
        save_state(state)
        print(f"已记录本次运行时间：{stamp}")
        print(f"状态文件：{STATE_PATH}")
        return 0
    print(json.dumps(state, ensure_ascii=False, indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="课件反馈巡检工具")
    sub = parser.add_subparsers(dest="command", required=True)

    p_fetch = sub.add_parser("fetch", help="拉取反馈并生成巡检工单")
    p_fetch.add_argument("--since", help="ISO 时间，只取该时间之后新建的反馈")
    p_fetch.add_argument("--new-only", action="store_true", help="只看新提交，不带状态过滤")
    p_fetch.add_argument("--status", default="open,in_progress", help="状态过滤，默认 open,in_progress")
    p_fetch.add_argument("--page-size", type=int, default=200)
    p_fetch.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR))
    p_fetch.set_defaults(func=cmd_fetch)

    p_summary = sub.add_parser("summary", help="课件维度聚合统计")
    p_summary.add_argument("--only-open", action="store_true")
    p_summary.add_argument("--limit", type=int, default=200)
    p_summary.add_argument("--subject-name")
    p_summary.set_defaults(func=cmd_summary)

    p_reply = sub.add_parser("reply", help="回写反馈状态与回复")
    p_reply.add_argument("feedback_id", type=int)
    p_reply.add_argument("--status", choices=["open", "in_progress", "resolved", "closed"])
    p_reply.add_argument("--reply")
    p_reply.set_defaults(func=cmd_reply)

    p_state = sub.add_parser("state", help="查看/推进巡检状态")
    p_state.add_argument("--show", action="store_true")
    p_state.add_argument("--advance", action="store_true")
    p_state.set_defaults(func=cmd_state)

    p_patch = sub.add_parser("patch-status", help="检查补丁是否已上线（线上文件 sha256 比对）")
    p_patch.add_argument("--manifest", default="courseware-patches/manifest.json")
    p_patch.set_defaults(func=cmd_patch_status)

    p_apply = sub.add_parser("apply-pending", help="按回写清单批量回写反馈（幂等）")
    p_apply.add_argument("--file", required=True, help="回写清单 JSON（含 items[]）")
    p_apply.add_argument("--report")
    p_apply.set_defaults(func=cmd_apply_pending)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
