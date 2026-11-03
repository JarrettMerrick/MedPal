# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""运维台账（保留一年）

[新增 2026-10-16] 需求：所有自动运维与手动运维操作都要留一年的清理历史，支持查询与审计。

为什么不让它复用 audit_logs（ModificationHistory）：
    审计日志是**全局敏感操作留痕**，按既有策略只保留 90 天（clean_old_audit_logs）。
    运维台账的诉求不同 —— 需要一年、且要能按"作业/批次/来源/结果"维度检索。
    两者并存：审计日志回答"谁动了系统"，本表回答"运维任务跑得怎么样、清理了哪些文件"。

写入方式：
    所有写入都走 `record()`，内部**自行兜底**（失败只记日志、不抛异常）。
    原因：台账是"记录"而不是"业务"，记录失败绝不能反过来让备份、清理等真实操作失败。
"""

import json
import logging
from datetime import timedelta

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app.models.ops import OpsHistory
from app.utils import utc_now

logger = logging.getLogger(__name__)

# 台账保留期（天）：需求确认为一年
OPS_HISTORY_RETENTION_DAYS = 365

# 来源
SOURCE_AUTO = "auto"      # 定时执行
SOURCE_MANUAL = "manual"  # 手动执行
SOURCE_SCAN = "scan"      # 孤儿清理流程（扫描/标记/执行/回滚）

SOURCE_LABELS = {
    SOURCE_AUTO: "定时执行",
    SOURCE_MANUAL: "手动执行",
    SOURCE_SCAN: "孤儿清理",
}


def record(
    db: Session,
    action: str,
    *,
    source: str = SOURCE_MANUAL,
    operator: str | None = None,
    success: bool = True,
    summary: str = "",
    detail: dict | None = None,
    duration_ms: int | None = None,
    job_id: str | None = None,
    batch_id: int | None = None,
) -> None:
    """写一条运维台账。

    自行 commit；任何异常都只记日志 —— 台账写不进去不应影响已完成的运维操作。
    """
    try:
        row = OpsHistory(
            source=source,
            action=action,
            job_id=job_id or (action if action else None),
            batch_id=batch_id,
            operator=operator or "system",
            success=bool(success),
            summary=(summary or "")[:2000],
            detail=json.dumps(detail, ensure_ascii=False) if detail else None,
            duration_ms=duration_ms,
            created_at=utc_now(),
        )
        db.add(row)
        db.commit()
    except Exception:
        logger.warning("写运维台账失败（已忽略，不影响业务）", exc_info=True)
        try:
            db.rollback()
        except Exception:
            pass


def query(
    db: Session,
    *,
    page: int = 1,
    page_size: int = 20,
    source: str | None = None,
    action: str | None = None,
    success: bool | None = None,
    keyword: str | None = None,
    start=None,
    end=None,
) -> tuple[list[OpsHistory], int]:
    """分页查询台账（倒序，最近的在最前）"""
    q = db.query(OpsHistory)
    if source:
        q = q.filter(OpsHistory.source == source)
    if action:
        q = q.filter(OpsHistory.action == action)
    if success is not None:
        q = q.filter(OpsHistory.success.is_(bool(success)))
    if keyword:
        like = f"%{keyword.strip()}%"
        q = q.filter(or_(
            OpsHistory.summary.like(like),
            OpsHistory.operator.like(like),
            OpsHistory.action.like(like),
        ))
    if start is not None:
        q = q.filter(OpsHistory.created_at >= start)
    if end is not None:
        q = q.filter(OpsHistory.created_at <= end)

    total = q.count()
    rows = (
        q.order_by(OpsHistory.created_at.desc(), OpsHistory.id.desc())
        .offset((max(page, 1) - 1) * page_size)
        .limit(page_size)
        .all()
    )
    return rows, total


def to_dict(row: OpsHistory) -> dict:
    """序列化（detail 反序列化为对象，便于前端展开查看）"""
    detail = None
    if row.detail:
        try:
            detail = json.loads(row.detail)
        except (ValueError, TypeError):
            detail = {"raw": row.detail}
    return {
        "id": row.id,
        "source": row.source,
        "source_label": SOURCE_LABELS.get(row.source, row.source),
        "action": row.action,
        "job_id": row.job_id,
        "batch_id": row.batch_id,
        "operator": row.operator,
        "success": bool(row.success),
        "summary": row.summary or "",
        "detail": detail,
        "duration_ms": row.duration_ms,
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


def clean_old(db: Session) -> dict:
    """删除超过保留期的台账（保留一年）。

    由每月调度任务调用。只删本表 —— 审计日志有自己的 90 天策略，两者互不干涉。
    """
    deadline = utc_now() - timedelta(days=OPS_HISTORY_RETENTION_DAYS)
    deleted = db.query(OpsHistory).filter(OpsHistory.created_at < deadline).delete()
    db.commit()
    if deleted:
        logger.info(
            "已清理 %d 条超过 %d 天的运维台账", deleted, OPS_HISTORY_RETENTION_DAYS,
        )
    return {"history": deleted, "retention_days": OPS_HISTORY_RETENTION_DAYS}


def cleanup_job() -> dict:
    """调度器入口：清理过期运维台账（自行管理会话）"""
    from app.database import SessionLocal

    db = SessionLocal()
    try:
        return clean_old(db)
    except Exception as e:
        logger.warning("清理运维台账失败: %s", e, exc_info=True)
        return {"ok": False}
    finally:
        db.close()