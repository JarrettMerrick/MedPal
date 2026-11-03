# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""排队号分配与历史回填。

[新增 2026-10-20] 排队号口径：`YY` + `MM` + 三位当月序号（如 2610041 = 26 年 10 月第 41 个任务）。

为什么不用「实时按创建顺序推算」：
    现算的号会随后续数据变化而漂移 —— 删掉一条当月任务，排在它后面的任务全部前移一位，
    而申请人手里记下的号并不会跟着变。因此号码必须**一次性分配后落库**。

为什么需要计数器表（queue_no_counters）：
    仅用「当月 max + 1」在删除当月最后一条任务后会**复用**该号码，等于一条号对应两条任务。
    计数器按月累加、只增不减，删除任务不会回收号码，也不会产生重号；
    SQLite 的 `INSERT .. ON CONFLICT DO UPDATE .. RETURNING` 单条语句完成自增，天然避免并发重号。

归月时区：
    created_at 落库为 naive UTC，这里统一 +8h 再取年月，与「北京业务日期」口径一致，
    避免月初 00:00-08:00 创建的任务被算进上个月。
"""

import logging
from datetime import datetime, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.models.queue_counter import QueueNoCounter
from app.models.task import DesignTask
from app.utils import utc_now

logger = logging.getLogger(__name__)

QUEUE_NO_LEN = 7          # YYMM + NNN
_SEQ_DIGITS = 3


def month_prefix(when: datetime | None = None) -> str:
    """取排队号的月份前缀 YYMM（按北京时间归月）。"""
    local = (when or utc_now()) + timedelta(hours=8)
    return f"{local.year % 100:02d}{local.month:02d}"


def format_queue_no(prefix: str, seq: int) -> str:
    """拼排队号：2610 + 041 = 2610041。"""
    return f"{prefix}{seq:0{_SEQ_DIGITS}d}"


def allocate_queue_no(db: Session, when: datetime | None = None) -> str:
    """为新任务分配排队号（原子自增，调用方需在同一事务内落库）。

    [重要] 本函数只做「取号」，不 commit：与任务创建同事务提交，
    保证「任务没建成功，号也不占」。
    """
    prefix = month_prefix(when)
    seq = _bump_counter(db, prefix)
    return format_queue_no(prefix, seq)


def _bump_counter(db: Session, prefix: str) -> int:
    """把当月计数器 +1 并返回新值。

    SQLite 用单条 UPSERT..RETURNING 完成（并发安全）；
    其它数据库退化为「查最大值 + 1」（当前项目仅使用 SQLite，保留以便迁移）。
    """
    from app.database import engine

    if engine.dialect.name == "sqlite":
        from sqlalchemy.dialects.sqlite import insert as sqlite_insert

        stmt = (
            sqlite_insert(QueueNoCounter)
            .values(prefix=prefix, last_seq=1)
            .on_conflict_do_update(
                index_elements=[QueueNoCounter.prefix],
                set_={QueueNoCounter.last_seq: QueueNoCounter.last_seq + 1},
            )
            .returning(QueueNoCounter.last_seq)
        )
        return int(db.execute(stmt).scalar_one())

    current = db.query(func.max(QueueNoCounter.last_seq)).filter(
        QueueNoCounter.prefix == prefix
    ).scalar()
    next_seq = int(current or 0) + 1
    row = db.get(QueueNoCounter, prefix)
    if row:
        row.last_seq = next_seq
    else:
        db.add(QueueNoCounter(prefix=prefix, last_seq=next_seq))
    db.flush()
    return next_seq


def backfill_queue_numbers(db: Session) -> dict:
    """为历史任务补排队号，并同步月度计数器（幂等，可每次启动执行）。

    规则：
      - 该月**从未分配过**号码（全部为空）→ 按创建时间顺序从 001 起顺排，
        这是一次性迁移的主路径；
      - 该月已有号码 → 只给漏号的任务追加在最大号之后，**绝不重排**，
        避免已对外提供的号码发生变化（例如手工补录的数据）。
    """
    rows = (
        db.query(DesignTask.id, DesignTask.queue_no, DesignTask.created_at)
        .filter(DesignTask.created_at.isnot(None))
        .order_by(DesignTask.created_at.asc(), DesignTask.id.asc())
        .all()
    )

    by_month: dict[str, list[tuple[int, str | None]]] = {}
    for task_id, queue_no, created_at in rows:
        by_month.setdefault(month_prefix(created_at), []).append((task_id, queue_no))

    assigned = 0
    for prefix, items in by_month.items():
        max_seq = 0
        for _, queue_no in items:
            if queue_no and len(queue_no) == QUEUE_NO_LEN and queue_no.isdigit():
                max_seq = max(max_seq, int(queue_no[4:]))

        next_seq = max_seq
        for task_id, queue_no in items:
            if queue_no:
                continue
            next_seq += 1
            db.query(DesignTask).filter(DesignTask.id == task_id).update(
                {DesignTask.queue_no: format_queue_no(prefix, next_seq)},
                synchronize_session=False,
            )
            assigned += 1
        max_seq = next_seq
        _ensure_counter(db, prefix, max_seq)

    db.flush()
    result = {"assigned": assigned, "months": len(by_month)}
    if assigned:
        logger.info(
            "排队号回填完成：%d 条任务，覆盖 %d 个月", assigned, len(by_month),
        )
    return result


def _ensure_counter(db: Session, prefix: str, seq: int) -> None:
    """把计数器抬到至少 seq（只增不减，避免回填后又被重复分配）。"""
    row = db.get(QueueNoCounter, prefix)
    if row is None:
        db.add(QueueNoCounter(prefix=prefix, last_seq=seq))
    elif row.last_seq < seq:
        row.last_seq = seq
