# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""孤儿图片「安全、可追溯、可回滚」清理流程

[新增 2026-10-16] 需求与设计
============================
原实现由每日 03:15 的定时任务无人参与地 `file.unlink()` 物理删除孤儿图片，而
`uploads/` **不在备份范围内** —— 一旦判定错误（`build_referenced_set` 漏登记模型
字段就会发生，历史上已真实出现过）即永久丢失。本模块替换该流程：

    ① 扫描（只读）→ 生成批次与完整文件清单，供人工审阅
    ② 标记（只改数据库状态，**文件仍在原处**）→ 进入 7 天延迟期
    ③ 期满 → 移入回收站（移动，不是 unlink）→ 30 天回收站保留期
    ④ 期满且无人回滚 → 才真正物理删除
    ⑤ 任一步骤前都可回滚：标记期撤销 = 零副作用；回收站期 = 移回原路径

关键设计
--------
- **物理删除的唯一入口是本文件的 `purge_due_trash()`**，且只处理"人工确认过、
  且回收站已到期"的文件。任何自动任务都不再直接删除孤儿图片。
- **执行前重算一次引用**：从"扫描"到"执行"可能相隔 7 天，期间数据库可能重新引用
  某个文件（恢复备份、补录数据）；已重新引用的自动拦截为「已排除」，不执行清理。
- **可疑目录不再静默跳过**：目录级异常保护改为"标记可疑 + 前端默认不勾选"，
  由人判断而不是系统替人决定"这次不清理"。
- **永久忽略清单**：人工排除时可选择永久忽略，后续扫描默认不再列出该路径。
- 全流程写 `ops_history`（保留一年），关键操作另写审计日志。
"""

import json
import logging
import os
import shutil
from datetime import timedelta
from pathlib import Path

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.config import DATA_ROOT
from app.models.ops import (
    BATCH_DONE,
    BATCH_MARKED,
    BATCH_PARTIAL,
    BATCH_REVIEWING,
    BATCH_STATUS_LABELS,
    ITEM_EXCLUDED,
    ITEM_KIND_LABELS,
    ITEM_MARKED,
    ITEM_PENDING,
    ITEM_PURGED,
    ITEM_QUARANTINED,
    ITEM_RESTORED,
    ITEM_STATUS_LABELS,
    OrphanCleanupBatch,
    OrphanCleanupItem,
    OrphanIgnorePath,
)
from app.services import ops_history_service as history
from app.utils import utc_now

logger = logging.getLogger(__name__)

# 延迟期与回收站保留期（自然日，已与需求确认）
DEFAULT_GRACE_DAYS = 7
DEFAULT_TRASH_DAYS = 30
# 回收站到期前多少天提醒管理员（给最后一次回滚机会）
NOTICE_DAYS_BEFORE = 3

# 回收站根目录：data/trash/orphan/<批次号>/<原相对路径>
TRASH_ROOTS = ("trash", "orphan")

# ── 文件类型判定（[新增 2026-10-21] 审阅页按类型选择预览方式）──────────
IMAGE_FILE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp"}
VIDEO_FILE_EXTS = {".mp4", ".mov", ".webm", ".m4v"}
PDF_FILE_EXTS = {".pdf"}
PPT_FILE_EXTS = {".ppt", ".pptx"}

FILE_TYPE_LABELS = {
    "image": "图片",
    "video": "视频",
    "pdf": "PDF",
    "ppt": "PPT",
    "other": "其他",
}


def file_type_of(rel_path: str | None) -> str:
    """按扩展名判断文件类型（image / video / pdf / ppt / other）。"""
    ext = os.path.splitext((rel_path or "").replace("\\", "/"))[1].lower()
    if ext in IMAGE_FILE_EXTS:
        return "image"
    if ext in VIDEO_FILE_EXTS:
        return "video"
    if ext in PDF_FILE_EXTS:
        return "pdf"
    if ext in PPT_FILE_EXTS:
        return "ppt"
    return "other"


def _uploads_root() -> Path:
    return Path(str(DATA_ROOT)) / "uploads"


def _trash_root() -> Path:
    return Path(str(DATA_ROOT)).joinpath(*TRASH_ROOTS)


def _batch_trash_dir(batch_no: str) -> Path:
    return _trash_root() / batch_no


def _safe_join(root: Path, rel_path: str) -> Path | None:
    """把相对路径拼到根目录下，并确认没有逃出根目录（路径穿越防护）。

    rel_path 来自数据库（扫描时相对 uploads 生成），但仍按不可信输入处理：
    一旦被篡改为 `../../etc/passwd`，回滚/删除会作用到数据目录之外。
    """
    if not rel_path:
        return None
    candidate = (root / rel_path.replace("\\", "/")).resolve()
    try:
        root_real = root.resolve()
    except OSError:
        return None
    if candidate != root_real and root_real not in candidate.parents:
        logger.error("拒绝越出根目录的路径: %s", rel_path)
        return None
    return candidate


# ── 扫描 ──────────────────────────────────────────────────────────────

def _next_batch_no(db: Session) -> str:
    """生成批次号：OC-YYYYMMDD-NNN（当天流水号）"""
    prefix = f"OC-{utc_now().strftime('%Y%m%d')}-"
    used = (
        db.query(func.count(OrphanCleanupBatch.id))
        .filter(OrphanCleanupBatch.batch_no.like(f"{prefix}%"))
        .scalar() or 0
    )
    for seq in range(used + 1, used + 200):
        candidate = f"{prefix}{seq:03d}"
        exists = (
            db.query(OrphanCleanupBatch.id)
            .filter(OrphanCleanupBatch.batch_no == candidate)
            .first()
        )
        if not exists:
            return candidate
    return f"{prefix}{int(utc_now().timestamp())}"


def scan(
    db: Session, operator: str = "system", *, source: str = "manual",
    include_ignored: bool = False,
) -> OrphanCleanupBatch:
    """扫描孤儿文件并生成待审阅批次（**只读，不删除、不移动任何文件**）

    [调整 2026-10-21] 扫描范围已从「仅图片」扩展为全部文件类型
    （图片 / PDF / PPT / 视频 / 压缩包等），预览与下载能力见 ops 路由。
    """
    from app.services.upload_service import build_referenced_set, collect_orphan_candidates

    referenced = build_referenced_set(db)
    result = collect_orphan_candidates(referenced)

    ignored: set[str] = set()
    if not include_ignored:
        ignored = {row[0] for row in db.query(OrphanIgnorePath.rel_path).all()}

    candidates = [c for c in result["candidates"] if c["rel_path"] not in ignored]
    total_bytes = sum(c["size_bytes"] for c in candidates)

    batch = OrphanCleanupBatch(
        batch_no=_next_batch_no(db),
        status=BATCH_REVIEWING,
        total_count=len(candidates),
        total_bytes=total_bytes,
        scanned_at=utc_now(),
        scanned_by=operator,
        scan_source=source,
        referenced_count=result["referenced_count"],
        skipped_by_age=result["skipped_by_age"],
        suspicious_dirs=json.dumps(result["suspicious_dirs"], ensure_ascii=False),
        grace_days=DEFAULT_GRACE_DAYS,
        trash_days=DEFAULT_TRASH_DAYS,
    )
    db.add(batch)
    db.flush()

    for item in candidates:
        db.add(OrphanCleanupItem(
            batch_id=batch.id, rel_path=item["rel_path"], group_dir=item["group_dir"],
            kind=item["kind"], size_bytes=item["size_bytes"], file_mtime=item["mtime"],
            suspicious=item["suspicious"], status=ITEM_PENDING,
        ))
    db.commit()

    summary = (
        f"扫描完成：命中 {len(candidates)} 个孤儿候选（{total_bytes / 1024 / 1024:.2f} MB）"
        f"，引用集合 {result['referenced_count']} 条"
        + (f"，保护期内跳过 {result['skipped_by_age']} 个新文件" if result["skipped_by_age"] else "")
        + (f"，可疑目录 {len(result['suspicious_dirs'])} 个" if result["suspicious_dirs"] else "")
    )
    history.record(
        db, "orphan_scan", source="auto" if source == "auto" else "scan",
        operator=operator, success=True, summary=summary,
        detail={
            "batch_no": batch.batch_no, "candidates": len(candidates), "bytes": total_bytes,
            "referenced_count": result["referenced_count"],
            "skipped_by_age": result["skipped_by_age"],
            "suspicious_dirs": result["suspicious_dirs"], "ignored": len(ignored),
        },
        batch_id=batch.id,
    )
    logger.info("孤儿图片扫描完成 batch=%s：%s", batch.batch_no, summary)
    return batch


def auto_scan_job() -> dict:
    """调度器入口：每日自动扫描（只扫描，不删除；生成待审阅批次并提醒管理员）"""
    from app.database import SessionLocal

    db = SessionLocal()
    try:
        batch = scan(db, "system", source="auto")
        if batch.total_count:
            _notify_admins(
                db, "孤儿文件待审阅",
                f"自动扫描发现 {batch.total_count} 个孤儿文件候选"
                f"（{batch.total_bytes / 1024 / 1024:.2f} MB，批次 {batch.batch_no}）。"
                "系统不会自动删除，请前往「系统设置 → 自动运维 → 孤儿文件清理」审阅确认。",
                batch_no=batch.batch_no,
            )
            db.commit()
        return {"candidates": batch.total_count, "batch_no": batch.batch_no}
    except Exception as e:
        logger.warning("孤儿图片自动扫描失败: %s", e, exc_info=True)
        return {"ok": False}
    finally:
        db.close()


# ── 查询 ──────────────────────────────────────────────────────────────

def _status_counts(db: Session, batch_id: int) -> dict[str, int]:
    rows = (
        db.query(OrphanCleanupItem.status, func.count(OrphanCleanupItem.id))
        .filter(OrphanCleanupItem.batch_id == batch_id)
        .group_by(OrphanCleanupItem.status)
        .all()
    )
    counts = {key: 0 for key in ITEM_STATUS_LABELS}
    for status, count in rows:
        counts[status] = count
    counts["pending_review"] = counts.get(ITEM_PENDING, 0)
    return counts


def batch_to_dict(db: Session, batch: OrphanCleanupBatch, with_counts: bool = True) -> dict:
    data = {
        "id": batch.id,
        "batch_no": batch.batch_no,
        "status": batch.status,
        "status_label": BATCH_STATUS_LABELS.get(batch.status, batch.status),
        "total_count": batch.total_count,
        "total_bytes": batch.total_bytes,
        "scanned_at": batch.scanned_at.isoformat() if batch.scanned_at else None,
        "scanned_by": batch.scanned_by,
        "scan_source": batch.scan_source,
        "referenced_count": batch.referenced_count,
        "skipped_by_age": batch.skipped_by_age,
        "suspicious_dirs": json.loads(batch.suspicious_dirs) if batch.suspicious_dirs else [],
        "marked_count": batch.marked_count,
        "marked_bytes": batch.marked_bytes,
        "marked_at": batch.marked_at.isoformat() if batch.marked_at else None,
        "marked_by": batch.marked_by,
        "grace_days": batch.grace_days,
        "mark_due_at": batch.mark_due_at.isoformat() if batch.mark_due_at else None,
        "executed_at": batch.executed_at.isoformat() if batch.executed_at else None,
        "executed_by": batch.executed_by,
        "purged_count": batch.purged_count,
        "purged_bytes": batch.purged_bytes,
        "blocked_count": batch.blocked_count,
        "trash_days": batch.trash_days,
        "purge_due_at": batch.purge_due_at.isoformat() if batch.purge_due_at else None,
        "restored_count": batch.restored_count,
        "notice_sent_at": batch.notice_sent_at.isoformat() if batch.notice_sent_at else None,
        "remark": batch.remark,
    }
    if with_counts:
        counts = _status_counts(db, batch.id)
        data["status_counts"] = counts
        data["pending_review"] = counts.get(ITEM_PENDING, 0)
    return data


def list_batches(
    db: Session, *, page: int = 1, page_size: int = 20, status: str | None = None,
) -> tuple[list[OrphanCleanupBatch], int]:
    q = db.query(OrphanCleanupBatch)
    if status:
        q = q.filter(OrphanCleanupBatch.status == status)
    total = q.count()
    rows = (
        q.order_by(OrphanCleanupBatch.id.desc())
        .offset((max(page, 1) - 1) * page_size).limit(page_size).all()
    )
    return rows, total


def get_batch(db: Session, batch_id: int) -> OrphanCleanupBatch | None:
    return db.query(OrphanCleanupBatch).filter(OrphanCleanupBatch.id == batch_id).first()


def get_item(db: Session, item_id: int) -> OrphanCleanupItem | None:
    return db.query(OrphanCleanupItem).filter(OrphanCleanupItem.id == item_id).first()


def list_items(
    db: Session, batch_id: int, *, page: int = 1, page_size: int = 50,
    status: str | None = None, kind: str | None = None,
    group_dir: str | None = None, keyword: str | None = None,
) -> tuple[list[OrphanCleanupItem], int]:
    q = db.query(OrphanCleanupItem).filter(OrphanCleanupItem.batch_id == batch_id)
    if status:
        q = q.filter(OrphanCleanupItem.status == status)
    if kind:
        q = q.filter(OrphanCleanupItem.kind == kind)
    if group_dir:
        q = q.filter(OrphanCleanupItem.group_dir == group_dir)
    if keyword:
        q = q.filter(OrphanCleanupItem.rel_path.like(f"%{keyword.strip()}%"))
    total = q.count()
    rows = (
        q.order_by(OrphanCleanupItem.rel_path.asc())
        .offset((max(page, 1) - 1) * page_size).limit(page_size).all()
    )
    return rows, total


def item_to_dict(item: OrphanCleanupItem) -> dict:
    # [调整 2026-10-21] 前端据此选择预览方式（图片 / PDF / 视频 / PPT 首屏图），
    # 并对「其他」类型改为只提供下载。
    file_type = file_type_of(item.rel_path)
    return {
        "id": item.id,
        "rel_path": item.rel_path,
        "file_ext": os.path.splitext(item.rel_path or "")[1].lower(),
        "file_type": file_type,
        "file_type_label": FILE_TYPE_LABELS.get(file_type, "其他"),
        "preview_mode": file_type,
        "can_preview": file_type != "other",
        "can_download": item.status != ITEM_PURGED,
        "group_dir": item.group_dir,
        "kind": item.kind,
        "kind_label": ITEM_KIND_LABELS.get(item.kind, item.kind),
        "size_bytes": item.size_bytes,
        "file_mtime": item.file_mtime.isoformat() if item.file_mtime else None,
        "suspicious": bool(item.suspicious),
        "status": item.status,
        "status_label": ITEM_STATUS_LABELS.get(item.status, item.status),
        "remark": item.remark,
        "operated_by": item.operated_by,
        "marked_at": item.marked_at.isoformat() if item.marked_at else None,
        "quarantined_at": item.quarantined_at.isoformat() if item.quarantined_at else None,
        "purged_at": item.purged_at.isoformat() if item.purged_at else None,
        "restored_at": item.restored_at.isoformat() if item.restored_at else None,
    }


def resolve_item_file(db: Session, item: OrphanCleanupItem) -> tuple[Path | None, str]:
    """定位明细对应的当前物理文件（供审阅预览 / 人工核查；只读，不移动不删除）。

    [新增 2026-10-16] 支持「孤儿图片被扫描到以后点击预览」：孤儿文件在清理流程
    的不同阶段位于不同位置，预览时必须按状态定位，否则会 404 或读错文件：
      - 待审阅 / 已排除 / 已标记 / 已恢复 → 仍在 uploads 原位置（rel_path）；
      - 回收站中（quarantined）→ 位于 data/trash/orphan/<批次号>/（trash_rel_path）；
      - 已彻底删除（purged）→ 文件已不存在，无法再提供查看。

    路径按不可信输入处理，统一经 _safe_join 防穿越（rel_path 来自数据库，
    但仍可能被篡改为 ../../ 形式）。

    Returns:
        (路径, 不可用原因)：路径为 None 时，原因文案可直接展示给使用者。
    """
    if item.status == ITEM_PURGED:
        return None, "文件已在回收站到期后被彻底删除，无法预览"
    if item.status == ITEM_QUARANTINED:
        batch = get_batch(db, item.batch_id)
        if batch is None:
            return None, "批次记录不存在"
        target = _safe_join(_batch_trash_dir(batch.batch_no), item.trash_rel_path or item.rel_path)
    else:
        target = _safe_join(_uploads_root(), item.rel_path)
    if target is None:
        return None, "文件路径不合法（已拒绝访问）"
    if not target.is_file():
        return None, "文件不存在（可能已被移动或手动删除）"
    return target, ""


def group_summary(db: Session, batch_id: int) -> list[dict]:
    """按目录汇总（审阅页筛选与统计用）"""
    rows = (
        db.query(
            OrphanCleanupItem.group_dir,
            func.count(OrphanCleanupItem.id),
            func.sum(OrphanCleanupItem.size_bytes),
        )
        .filter(OrphanCleanupItem.batch_id == batch_id)
        .group_by(OrphanCleanupItem.group_dir)
        .all()
    )
    result = [
        {"group_dir": g or ".", "count": int(c or 0), "bytes": int(b or 0)}
        for g, c, b in rows
    ]
    result.sort(key=lambda x: x["count"], reverse=True)
    return result


# ── 审阅：排除 / 标记 / 撤销 ──────────────────────────────────────────

def exclude_items(
    db: Session, batch: OrphanCleanupBatch, item_ids: list[int],
    *, permanent: bool = False, operator: str = "", reason: str = "",
) -> dict:
    """标记为「已排除」（人工判定不是孤儿）。permanent=True 时写入永久忽略清单。"""
    items = (
        db.query(OrphanCleanupItem)
        .filter(OrphanCleanupItem.batch_id == batch.id, OrphanCleanupItem.id.in_(item_ids))
        .all()
    ) if item_ids else []
    if not items:
        return {"excluded": 0, "ignored": 0}

    now = utc_now()
    for item in items:
        item.status = ITEM_EXCLUDED
        item.excluded_at = now
        item.operated_by = operator
        item.remark = reason or ("人工排除" + ("（永久忽略）" if permanent else ""))

    ignored = 0
    if permanent:
        existing = {
            row[0] for row in
            db.query(OrphanIgnorePath.rel_path)
            .filter(OrphanIgnorePath.rel_path.in_([i.rel_path for i in items])).all()
        }
        for item in items:
            if item.rel_path in existing:
                continue
            db.add(OrphanIgnorePath(
                rel_path=item.rel_path, reason=reason or "人工排除时选择永久忽略",
                created_by=operator, created_at=now,
            ))
            ignored += 1

    db.commit()
    history.record(
        db, "orphan_exclude", source="scan", operator=operator,
        summary=f"排除 {len(items)} 个候选（永久忽略 {ignored} 个）",
        detail={"batch_no": batch.batch_no, "item_ids": item_ids[:200], "permanent": permanent},
        batch_id=batch.id,
    )
    return {"excluded": len(items), "ignored": ignored}


def mark_items(
    db: Session, batch: OrphanCleanupBatch, item_ids: list[int] | None,
    *, include_suspicious: bool = False, operator: str = "",
) -> dict:
    """标记待清理（**不移动、不删除文件**），开始延迟期倒计时。

    item_ids=None 表示"标记当前所有待审阅项"；可疑目录默认不参与全选，
    必须显式 include_suspicious=True 才会被标记（由人决定，不由系统代劳）。
    """
    q = db.query(OrphanCleanupItem).filter(
        OrphanCleanupItem.batch_id == batch.id,
        OrphanCleanupItem.status == ITEM_PENDING,
    )
    if item_ids:
        q = q.filter(OrphanCleanupItem.id.in_(item_ids))
    if not include_suspicious:
        q = q.filter(OrphanCleanupItem.suspicious.is_(False))
    items = q.all()

    skipped_suspicious = 0
    if not include_suspicious:
        skipped_suspicious = (
            db.query(func.count(OrphanCleanupItem.id))
            .filter(
                OrphanCleanupItem.batch_id == batch.id,
                OrphanCleanupItem.status == ITEM_PENDING,
                OrphanCleanupItem.suspicious.is_(True),
            ).scalar() or 0
        )
    if not items:
        return {"marked": 0, "bytes": 0, "skipped_suspicious": skipped_suspicious}

    now = utc_now()
    total_bytes = 0
    for item in items:
        item.status = ITEM_MARKED
        item.marked_at = now
        item.operated_by = operator
        item.remark = "已确认待清理，进入延迟期"
        total_bytes += item.size_bytes

    # 同一批次可能分多次标记，累计而非覆盖
    batch.marked_count = (batch.marked_count or 0) + len(items)
    batch.marked_bytes = (batch.marked_bytes or 0) + total_bytes
    batch.marked_at = batch.marked_at or now
    batch.marked_by = operator
    batch.grace_days = batch.grace_days or DEFAULT_GRACE_DAYS
    batch.mark_due_at = now + timedelta(days=batch.grace_days)
    batch.status = BATCH_MARKED
    db.commit()

    history.record(
        db, "orphan_mark", source="scan", operator=operator,
        summary=(
            f"标记 {len(items)} 个文件待清理（{total_bytes / 1024 / 1024:.2f} MB），"
            f"将于 {batch.grace_days} 天后移入回收站"
            + (f"；因可疑跳过 {skipped_suspicious} 个（需单独勾选）" if skipped_suspicious else "")
        ),
        detail={"batch_no": batch.batch_no, "marked": len(items), "bytes": total_bytes,
                "mark_due_at": batch.mark_due_at.isoformat() if batch.mark_due_at else None},
        batch_id=batch.id,
    )
    return {"marked": len(items), "bytes": total_bytes, "skipped_suspicious": skipped_suspicious}


def unmark_items(
    db: Session, batch: OrphanCleanupBatch, item_ids: list[int] | None, *, operator: str = "",
) -> dict:
    """撤销标记（文件本就在原处，无任何副作用）。item_ids=None 表示撤销全部已标记项。"""
    q = db.query(OrphanCleanupItem).filter(
        OrphanCleanupItem.batch_id == batch.id,
        OrphanCleanupItem.status == ITEM_MARKED,
    )
    if item_ids:
        q = q.filter(OrphanCleanupItem.id.in_(item_ids))
    items = q.all()
    if not items:
        return {"unmarked": 0}

    released = 0
    for item in items:
        released += item.size_bytes
        item.status = ITEM_PENDING
        item.marked_at = None
        item.operated_by = operator
        item.remark = "已撤销标记"

    batch.marked_count = max(0, (batch.marked_count or 0) - len(items))
    batch.marked_bytes = max(0, (batch.marked_bytes or 0) - released)
    if batch.marked_count == 0:
        batch.status = BATCH_REVIEWING
        batch.mark_due_at = None
    db.commit()

    history.record(
        db, "orphan_unmark", source="scan", operator=operator,
        summary=f"撤销标记 {len(items)} 个文件（文件仍在原位置，未发生任何移动）",
        detail={"batch_no": batch.batch_no, "unmarked": len(items)},
        batch_id=batch.id,
    )
    return {"unmarked": len(items)}


# ── 执行：移入回收站 ──────────────────────────────────────────────────

def execute_batch(
    db: Session, batch: OrphanCleanupBatch, *, operator: str = "system", source: str = "manual",
) -> dict:
    """把「已标记」的文件移入回收站（**不是物理删除**，可回滚）。

    执行前重算引用集合：从"扫描"到"执行"可能相隔 7 天，期间数据库可能重新引用某个
    文件（恢复备份、补录数据）。已被重新引用的自动拦截为「已排除」并记录原因。
    """
    from app.services.upload_service import build_referenced_set, is_orphan_path

    items = (
        db.query(OrphanCleanupItem)
        .filter(
            OrphanCleanupItem.batch_id == batch.id,
            OrphanCleanupItem.status == ITEM_MARKED,
        ).all()
    )
    if not items:
        return {"moved": 0, "blocked": 0, "bytes": 0, "failed": 0}

    referenced = build_referenced_set(db)
    trash_dir = _batch_trash_dir(batch.batch_no)
    uploads = _uploads_root()
    now = utc_now()

    moved = blocked = 0
    moved_bytes = 0
    blocked_paths: list[str] = []
    failed: list[str] = []

    for item in items:
        # ── 闸门：执行前复核引用 ──
        if not is_orphan_path(item.rel_path, item.kind, referenced):
            item.status = ITEM_EXCLUDED
            item.remark = "执行前复核拦截：该文件已被数据库重新引用，未执行清理"
            item.operated_by = operator
            item.excluded_at = now
            blocked += 1
            blocked_paths.append(item.rel_path)
            logger.warning("孤儿清理复核拦截（文件已被重新引用）: %s", item.rel_path)
            continue

        src = _safe_join(uploads, item.rel_path)
        if src is None or not src.exists():
            item.status = ITEM_EXCLUDED
            item.remark = "执行时文件已不存在（可能已被人工处理）"
            item.operated_by = operator
            item.excluded_at = now
            blocked += 1
            continue

        dst = _safe_join(trash_dir, item.rel_path)
        if dst is None:
            failed.append(item.rel_path)
            continue
        try:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src), str(dst))
        except (OSError, shutil.Error) as exc:
            logger.warning("移入回收站失败 %s: %s", item.rel_path, exc)
            failed.append(item.rel_path)
            continue

        item.status = ITEM_QUARANTINED
        item.trash_rel_path = item.rel_path
        item.quarantined_at = now
        item.operated_by = operator
        item.remark = f"已移入回收站，{batch.trash_days or DEFAULT_TRASH_DAYS} 天内可回滚"
        moved += 1
        moved_bytes += item.size_bytes

    batch.executed_at = now
    batch.executed_by = operator
    batch.purged_count = (batch.purged_count or 0) + moved
    batch.purged_bytes = (batch.purged_bytes or 0) + moved_bytes
    batch.blocked_count = (batch.blocked_count or 0) + blocked
    batch.trash_days = batch.trash_days or DEFAULT_TRASH_DAYS
    batch.purge_due_at = now + timedelta(days=batch.trash_days)
    batch.status = BATCH_PARTIAL if (blocked or failed) else BATCH_DONE
    db.commit()

    summary = (
        f"已移入回收站 {moved} 个文件（{moved_bytes / 1024 / 1024:.2f} MB），"
        f"回收站保留 {batch.trash_days} 天，到期后才会真正删除"
        + (f"；复核拦截 {blocked} 个（已被重新引用）" if blocked else "")
        + (f"；失败 {len(failed)} 个" if failed else "")
    )
    history.record(
        db, "orphan_execute", source="auto" if source == "auto" else "scan",
        operator=operator, success=not failed, summary=summary,
        detail={
            "batch_no": batch.batch_no, "moved": moved, "bytes": moved_bytes,
            "blocked": blocked, "blocked_paths": blocked_paths[:100], "failed": failed[:100],
            "purge_due_at": batch.purge_due_at.isoformat() if batch.purge_due_at else None,
        },
        batch_id=batch.id,
    )
    if moved:
        _notify_admins(
            db, "孤儿文件已移入回收站",
            f"{moved} 个文件已从 uploads 移入回收站（批次 {batch.batch_no}），保留至 "
            f"{batch.purge_due_at.strftime('%Y-%m-%d') if batch.purge_due_at else ''}，"
            "此前可随时在「自动运维 → 孤儿文件清理」中回滚恢复。",
            batch_no=batch.batch_no,
        )
        db.commit()

    logger.info("孤儿清理执行完成 batch=%s：%s", batch.batch_no, summary)
    return {"moved": moved, "blocked": blocked, "bytes": moved_bytes, "failed": len(failed)}


# ── 回滚 ──────────────────────────────────────────────────────────────

def restore_items(
    db: Session, batch: OrphanCleanupBatch, item_ids: list[int] | None, *, operator: str = "",
) -> dict:
    """回滚：把文件恢复到原始位置。

    - 延迟期内（已标记未执行）：文件本就在原处，撤销标记即可，零副作用
    - 回收站期内（已执行未删除）：从回收站移回原路径
    - 已彻底删除：物理文件已不存在，如实标记不可恢复（不假装成功）
    """
    q = db.query(OrphanCleanupItem).filter(
        OrphanCleanupItem.batch_id == batch.id,
        OrphanCleanupItem.status.in_((ITEM_MARKED, ITEM_QUARANTINED, ITEM_PURGED)),
    )
    if item_ids:
        q = q.filter(OrphanCleanupItem.id.in_(item_ids))
    items = q.all()
    if not items:
        return {"restored": 0, "unmarked": 0, "unrecoverable": 0, "conflicts": 0}

    now = utc_now()
    uploads = _uploads_root()
    trash_dir = _batch_trash_dir(batch.batch_no)
    unmarked = restored = unrecoverable = conflicts = 0
    restored_bytes = 0

    for item in items:
        if item.status == ITEM_MARKED:
            item.status = ITEM_PENDING
            item.marked_at = None
            item.operated_by = operator
            item.remark = "回滚：撤销待清理标记（文件始终在原位置）"
            unmarked += 1
            continue

        if item.status == ITEM_PURGED:
            item.operated_by = operator
            item.remark = "回滚失败：文件已被彻底删除，无法恢复"
            unrecoverable += 1
            continue

        src = _safe_join(trash_dir, item.trash_rel_path or item.rel_path)
        dst = _safe_join(uploads, item.rel_path)
        if src is None or dst is None or not src.exists():
            item.operated_by = operator
            item.remark = "回滚失败：回收站中的文件不存在"
            unrecoverable += 1
            continue
        if dst.exists():
            # 不覆盖：目标位置已有文件（可能是人工重新上传），如实报告冲突
            item.operated_by = operator
            item.remark = "回滚冲突：原位置已存在同名文件，未覆盖"
            conflicts += 1
            continue
        try:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(src), str(dst))
        except (OSError, shutil.Error) as exc:
            logger.warning("回滚失败 %s: %s", item.rel_path, exc)
            item.operated_by = operator
            item.remark = f"回滚失败：{exc}"
            unrecoverable += 1
            continue

        item.status = ITEM_RESTORED
        item.restored_at = now
        item.operated_by = operator
        item.remark = "已回滚恢复到原始位置"
        restored += 1
        restored_bytes += item.size_bytes

    batch.restored_count = (batch.restored_count or 0) + restored + unmarked
    # [修复 2026-10-16] 必须先显式 flush：SessionLocal 配置为 autoflush=False，
    # 否则 _quarantined_left 读到的仍是数据库里的旧状态（本次恢复尚未写入事务），
    # 会把"已全部回滚"误判为"仍有回收站文件"，导致批次停留在「已执行」、
    # 且保留一个已无意义的回收站到期时间（页面上显示错误的到期信息）。
    db.flush()
    # 全部回滚后批次回到「待审阅」，便于重新审阅；仍有回收站文件则保持原状态
    if batch.status in (BATCH_DONE, BATCH_PARTIAL) and not _quarantined_left(db, batch.id):
        batch.status = BATCH_REVIEWING
        batch.purge_due_at = None
    db.commit()

    _prune_empty_dirs(trash_dir)

    summary = (
        f"回滚完成：撤销标记 {unmarked} 个、从回收站恢复 {restored} 个"
        f"（{restored_bytes / 1024 / 1024:.2f} MB）"
        + (f"；已被彻底删除无法恢复 {unrecoverable} 个" if unrecoverable else "")
        + (f"；原位置已有同名文件未覆盖 {conflicts} 个" if conflicts else "")
    )
    history.record(
        db, "orphan_restore", source="scan", operator=operator,
        success=unrecoverable == 0, summary=summary,
        detail={"batch_no": batch.batch_no, "unmarked": unmarked, "restored": restored,
                "unrecoverable": unrecoverable, "conflicts": conflicts},
        batch_id=batch.id,
    )
    logger.info("孤儿清理回滚 batch=%s：%s", batch.batch_no, summary)
    return {"restored": restored, "unmarked": unmarked,
            "unrecoverable": unrecoverable, "conflicts": conflicts}


def _quarantined_left(db: Session, batch_id: int) -> int:
    return (
        db.query(func.count(OrphanCleanupItem.id))
        .filter(
            OrphanCleanupItem.batch_id == batch_id,
            OrphanCleanupItem.status == ITEM_QUARANTINED,
        ).scalar() or 0
    )


# ── 定时执行（到期才动）───────────────────────────────────────────────

def purge_due_marks() -> dict:
    """调度器入口：把所有「延迟期已满」的批次移入回收站。

    这是"保留 7 天，期满后自动执行"的落地点 —— 注意此步仍**不是物理删除**，
    而是移入回收站（可回滚）。
    """
    from app.database import SessionLocal

    db = SessionLocal()
    try:
        due = (
            db.query(OrphanCleanupBatch)
            .filter(
                OrphanCleanupBatch.status == BATCH_MARKED,
                OrphanCleanupBatch.mark_due_at.isnot(None),
                OrphanCleanupBatch.mark_due_at <= utc_now(),
            ).all()
        )
        total_moved = total_blocked = 0
        for batch in due:
            result = execute_batch(db, batch, operator="system", source="auto")
            total_moved += result["moved"]
            total_blocked += result["blocked"]
        if due:
            logger.info(
                "孤儿清理到期执行：%d 个批次，移入回收站 %d 个文件（复核拦截 %d）",
                len(due), total_moved, total_blocked,
            )
        return {"batches": len(due), "moved": total_moved, "blocked": total_blocked}
    except Exception as e:
        logger.warning("孤儿清理到期执行失败: %s", e, exc_info=True)
        return {"ok": False}
    finally:
        db.close()


def purge_due_trash() -> dict:
    """调度器入口：回收站保留期满后**真正物理删除**（全流程唯一的物理删除入口）。

    只处理"已被人工确认、且回收站已到期"的文件；到期前由 notify_trash_due 提前提醒。
    """
    from app.database import SessionLocal

    db = SessionLocal()
    try:
        due_batches = (
            db.query(OrphanCleanupBatch)
            .filter(
                OrphanCleanupBatch.purge_due_at.isnot(None),
                OrphanCleanupBatch.purge_due_at <= utc_now(),
            ).all()
        )
        purged = freed = 0
        for batch in due_batches:
            items = (
                db.query(OrphanCleanupItem)
                .filter(
                    OrphanCleanupItem.batch_id == batch.id,
                    OrphanCleanupItem.status == ITEM_QUARANTINED,
                ).all()
            )
            if not items:
                # 没有待删项就清掉到期时间，避免每轮重复扫到同一批次
                batch.purge_due_at = None
                db.commit()
                continue

            trash_dir = _batch_trash_dir(batch.batch_no)
            now = utc_now()
            deleted = 0
            for item in items:
                target = _safe_join(trash_dir, item.trash_rel_path or item.rel_path)
                size = item.size_bytes or 0
                if target is not None and target.exists():
                    try:
                        target.unlink()
                    except OSError as exc:
                        logger.warning("回收站文件删除失败 %s: %s", item.rel_path, exc)
                        continue
                item.status = ITEM_PURGED
                item.purged_at = now
                item.operated_by = "system"
                item.remark = "回收站保留期已满，已彻底删除（不可恢复）"
                deleted += 1
                freed += size

            batch.purge_due_at = None
            batch.status = BATCH_DONE
            db.commit()
            purged += deleted
            _prune_empty_dirs(trash_dir)

            history.record(
                db, "orphan_purge", source="auto", operator="system",
                summary=(
                    f"回收站期满，彻底删除 {deleted} 个文件"
                    f"（{freed / 1024 / 1024:.2f} MB），此操作不可回滚"
                ),
                detail={"batch_no": batch.batch_no, "purged": deleted},
                batch_id=batch.id,
            )

        if purged:
            logger.info("孤儿清理回收站期满：彻底删除 %d 个文件", purged)
        return {"purged": purged, "bytes": freed}
    except Exception as e:
        logger.warning("回收站到期清理失败: %s", e, exc_info=True)
        return {"ok": False}
    finally:
        db.close()


def notify_trash_due() -> dict:
    """调度器入口：回收站到期前提醒管理员（给最后一次回滚机会）"""
    from app.database import SessionLocal

    db = SessionLocal()
    try:
        deadline = utc_now() + timedelta(days=NOTICE_DAYS_BEFORE)
        rows = (
            db.query(OrphanCleanupBatch)
            .filter(
                OrphanCleanupBatch.purge_due_at.isnot(None),
                OrphanCleanupBatch.purge_due_at <= deadline,
                OrphanCleanupBatch.notice_sent_at.is_(None),
            ).all()
        )
        sent = 0
        for batch in rows:
            left = _quarantined_left(db, batch.id)
            if not left:
                batch.purge_due_at = None
                continue
            _notify_admins(
                db, "孤儿文件即将被彻底删除",
                f"批次 {batch.batch_no} 中有 {left} 个文件将在 "
                f"{batch.purge_due_at.strftime('%Y-%m-%d') if batch.purge_due_at else ''} "
                "被彻底删除，此后无法回滚。如属误判，请尽快在"
                "「系统设置 → 自动运维 → 孤儿文件清理」中回滚恢复。",
                batch_no=batch.batch_no,
            )
            batch.notice_sent_at = utc_now()
            sent += 1
        if sent:
            db.commit()
            history.record(
                db, "orphan_purge_notice", source="auto", operator="system",
                summary=f"已发送 {sent} 条回收站到期提醒（到期前 {NOTICE_DAYS_BEFORE} 天）",
                detail={"batches": [b.batch_no for b in rows]},
            )
        return {"notified": sent}
    except Exception as e:
        logger.warning("回收站到期提醒失败: %s", e, exc_info=True)
        return {"ok": False}
    finally:
        db.close()


# ── 工具 ──────────────────────────────────────────────────────────────

def _prune_empty_dirs(root: Path) -> None:
    """清理回收站里的空目录（自下而上）；失败不影响主流程"""
    if not root.exists():
        return
    try:
        for path in sorted(root.rglob("*"), key=lambda p: len(p.parts), reverse=True):
            if not path.is_dir():
                continue
            try:
                next(path.iterdir())
            except StopIteration:
                try:
                    path.rmdir()
                except OSError:
                    pass
            except OSError:
                continue
    except Exception as exc:
        logger.debug("清理回收站空目录时出现异常（已忽略）: %s", exc)


def _notify_admins(db: Session, title: str, content: str, *, batch_no: str | None = None) -> None:
    """向拥有 system.backup / system.config 权限的在岗账号发站内信。

    不复用 backup_service._notify_system_admins：那个函数带"按级别全局去重 6 小时"的
    节流，用于磁盘/数据库水位告警；孤儿清理的提醒需要按批次去重（同一批次只提醒一次），
    混用会让两者互相抑制。
    """
    try:
        from app.dependencies import PERM_SYSTEM_BACKUP, PERM_SYSTEM_CONFIG, has_permission
        from app.models.user import User
        from app.services import notification_center

        targets = [
            u.employee_id
            for u in db.query(User).filter(User.is_active == True).all()  # noqa: E712
            if has_permission(u, PERM_SYSTEM_BACKUP) or has_permission(u, PERM_SYSTEM_CONFIG)
        ]
        if not targets:
            return
        notification_center.emit(
            db, "system.alert",
            context={"级别": "WARNING", "标题": title, "内容": content},
            recipients=targets,
            related_type="orphan_cleanup",
            fallback_title=f"[提示] {title}",
            fallback_content=content,
        )
        logger.info("孤儿清理提醒已发送：%s（批次 %s，收件人 %d）", title, batch_no, len(targets))
    except Exception:
        logger.warning("孤儿清理提醒发送失败（已忽略）", exc_info=True)