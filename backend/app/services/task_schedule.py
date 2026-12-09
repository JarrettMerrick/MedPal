# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""协作需求排期算法（紧急度 / 队列顺序 / 预计完成日期 / 产能统计）

[新增 2026-09-30] 与业务写入逻辑分离，本模块只做**计算与统计**，便于单独验证：

    compute_urgency          紧急度（十分紧急 / 紧急 / 普通）
    queue_sort_key           队列排序键（需求时间优先，其次生成时间）
    build_queue_order        给一批任务编号排队序号（仅「排队中」参与）
    is_overdue / workdays_left 逾期判定与剩余工作日
    collect_stats            近 N 天产能与各状态平均停留（估算与统计的数据源）
    estimate_finish          预计完成日期（手工填写优先，否则系统估算）

口径（已与需求方确认）：
- 全部按**工作日**计算，只跳过周六、周日，不扣法定节假日；
- 紧急度以「需求时间 − 生成时间」的工作日数 W 判定：
      W < 3           → 十分紧急（含需求时间早于生成时间：补录 / 领导催办）
      3 ≤ W ≤ 7       → 紧急
      W > 7           → 普通
  无需求时间的任务按"普通"处理（其顺序仍按生成时间先来先做）；
- 排期序号**只对「排队中」的任务计算**，并按需求时间由近到远排序，
  无需求时间的排在最后（先来先做）；已作废、已安装完成的任务不入队；
- 序号是"实时计算值"：新任务插入会让后面的任务顺延，因此绝不落库。
"""

import logging
import math
from collections import defaultdict
from datetime import date, datetime, timedelta

from sqlalchemy.orm import Session

from app.models.task import (
    ACTIVE_STATUSES, STATUS_CANCELLED, STATUS_COPY_CHECK, STATUS_DESIGNING,
    STATUS_INSTALLED, STATUS_PENDING_PURCHASE, STATUS_PURCHASING, STATUS_QUEUED,
    STATUS_REVIEWING, STATUS_REVISING, STATUS_TO_CONFIRM, DesignTask,
)
from app.workday import add_workdays, to_date, workdays_between

logger = logging.getLogger(__name__)

# ── 紧急度 ───────────────────────────────────────────────────────────
URGENCY_CRITICAL = "critical"   # 十分紧急
URGENCY_URGENT = "urgent"       # 紧急
URGENCY_NORMAL = "normal"       # 普通

URGENCY_LABELS = {
    URGENCY_CRITICAL: "十分紧急",
    URGENCY_URGENT: "紧急",
    URGENCY_NORMAL: "普通",
}

# 阈值：W < 3 个工作日 → 十分紧急；3 ≤ W ≤ 7 → 紧急；W > 7 → 普通
CRITICAL_MAX_WORKDAYS = 3
URGENT_MAX_WORKDAYS = 7

# ── 产能统计窗口与兜底值 ─────────────────────────────────────────────
CAPACITY_WINDOW_DAYS = 90      # 产能统计回溯窗口（自然日）
MIN_SAMPLE_SIZE = 5            # 样本不足时退化为固定经验值
FALLBACK_DAYS_PER_TASK = 3     # 经验值：每个任务约 3 个工作日
FALLBACK_STATUS_WORKDAYS = 3   # 进行中任务的剩余时间兜底


def compute_urgency(created_at, demand_date) -> str:
    """按「需求时间 − 生成时间」的工作日数判定紧急度。

    需求时间早于生成时间（W < 0）视为十分紧急：这类任务通常是补录或
    领导临时催办，交付窗口已经为负，必须排在队列里被优先处理。
    """
    if not demand_date:
        return URGENCY_NORMAL

    window = workdays_between(to_date(created_at), to_date(demand_date))
    if window < CRITICAL_MAX_WORKDAYS:
        return URGENCY_CRITICAL
    if window <= URGENT_MAX_WORKDAYS:
        return URGENCY_URGENT
    return URGENCY_NORMAL


def is_overdue(task: DesignTask, today: date | None = None) -> bool:
    """是否已逾期：超过需求时间仍未「已安装完成」（已作废不计）。"""
    if not task.demand_date or task.status in (STATUS_INSTALLED, STATUS_CANCELLED):
        return False
    return (today or date.today()) > to_date(task.demand_date)


def workdays_left(task: DesignTask, today: date | None = None) -> int | None:
    """距需求时间还剩多少个工作日（负数=已超期；无需求时间返回 None）。"""
    if not task.demand_date:
        return None
    return workdays_between(today or date.today(), to_date(task.demand_date))


def queue_sort_key(task: DesignTask):
    """队列排序键：有需求时间的在前（按需求时间升序），其余按生成时间先来先做。

    同值时统一用生成时间兜底，保证顺序稳定（不依赖数据库返回顺序）。
    """
    created = task.created_at or datetime.min
    if task.demand_date:
        return (0, task.demand_date, created)
    return (1, created, created)


def build_queue_order(tasks: list[DesignTask]) -> dict[int, int]:
    """给一批任务计算排队序号（1 起）。

    只有「排队中」的任务参与排队；其余状态（进行中 / 已下单 / 已安装 / 已作废）
    不分配序号 —— 它们不在队列里，但其中的"进行中"任务会占用产能，
    这一点由 estimate_finish 通过产能统计体现，而不是占用队列号。
    """
    queued = [t for t in tasks if t.status == STATUS_QUEUED]
    queued.sort(key=queue_sort_key)
    return {t.id: index + 1 for index, t in enumerate(queued)}


# ── 产能与耗时统计 ───────────────────────────────────────────────────

def collect_stats(db: Session, window_days: int = CAPACITY_WINDOW_DAYS) -> dict:
    """统计近期产能与各状态平均停留（估算完成日期、状态耗时展示共用）。

    返回：
        {
          "sample": 样本任务数（窗口内已完成）,
          "capacity": 日均产能（任务/工作日，样本不足时为 None）,
          "avg_total_workdays": 平均总周期（工作日）,
          "status_workdays": {状态: 平均停留工作日},
        }

    统计窗口内的"工作日总量"用 workdays_between 计算，与紧急度、估算同口径。
    """
    today = date.today()
    cutoff = today - timedelta(days=window_days)

    completed = (
        db.query(DesignTask)
        .filter(
            DesignTask.status == STATUS_INSTALLED,
            DesignTask.installed_at.isnot(None),
            DesignTask.installed_at >= datetime.combine(cutoff, datetime.min.time()),
        )
        .all()
    )

    stats = {
        "sample": len(completed),
        "capacity": None,
        "avg_total_workdays": None,
        "status_workdays": {},
    }

    if not completed:
        return stats

    # 日均产能 = 完成任务数 ÷ 窗口内工作日数
    window_workdays = workdays_between(cutoff, today)
    if window_workdays > 0:
        stats["capacity"] = len(completed) / window_workdays

    # 各状态停留时长：用主表的状态进入时间逐段计算（比回溯 timeline 更省查询）
    durations: dict[str, list[int]] = defaultdict(list)
    totals: list[int] = []
    for task in completed:
        # [调整 2026-11-03] 不需要制作的需求没有「待采购 / 采购中」两段，
        # 其「待审核」直接接到「待验收」；否则审核段会因为 pending_purchase_at 为空而丢失。
        review_end = "pending_purchase_at" if task.pending_purchase_at else "to_confirm_at"
        # 状态 → (进入该状态的时间字段, 下一个时间字段)
        segments = (
            (STATUS_QUEUED, "queued_at", "copy_check_at"),
            (STATUS_COPY_CHECK, "copy_check_at", "designing_at"),
            (STATUS_DESIGNING, "designing_at", "reviewing_at"),
            (STATUS_REVIEWING, "reviewing_at", review_end),
            (STATUS_REVISING, "revising_at", "designing_at"),
            (STATUS_PENDING_PURCHASE, "pending_purchase_at", "purchasing_at"),
            (STATUS_PURCHASING, "purchasing_at", "to_confirm_at"),
            (STATUS_TO_CONFIRM, "to_confirm_at", "installed_at"),
        )
        start_end = []
        for status, start_field, end_field in segments:
            start_val = getattr(task, start_field, None)
            end_val = getattr(task, end_field, None)
            if start_val and end_val:
                durations[status].append(workdays_between(start_val, end_val))
                start_end.append((start_val, end_val))
        if task.created_at and task.installed_at:
            totals.append(workdays_between(task.created_at, task.installed_at))

    stats["status_workdays"] = {
        status: round(sum(values) / len(values), 2)
        for status, values in durations.items() if values
    }
    if totals:
        stats["avg_total_workdays"] = round(sum(totals) / len(totals), 2)

    return stats


# ── 预计完成日期 ─────────────────────────────────────────────────────

def estimate_finish(
    task: DesignTask,
    seq: int | None,
    stats: dict,
    today: date | None = None,
) -> tuple[date | None, bool]:
    """返回 (预计完成日期, 是否为系统估算)。

    规则（已与需求方确认）：
      1. 品牌部手工填写了计划完成日期 → 使用它，且不算"系统估算"；
      2. 「排队中」→ 今天 + 队列位置 ÷ 日均产能 个工作日（样本不足时按经验值 3 个工作日/任务）；
      3. 进行中 / 已下单采购 → 今天 + 该状态的平均停留工作日（体现"采购周期"的现实不确定性）；
      4. 已安装完成 → 实际完成日期；已作废 → 无。
    """
    today = today or date.today()

    if task.status == STATUS_CANCELLED:
        return None, False
    if task.planned_finish_date:
        return to_date(task.planned_finish_date), False
    if task.status == STATUS_INSTALLED:
        return (to_date(task.installed_at) if task.installed_at else None), False

    status_workdays: dict = stats.get("status_workdays") or {}

    if task.status == STATUS_QUEUED:
        capacity = stats.get("capacity")
        if capacity and capacity > 0:
            wait_workdays = math.ceil((seq or 1) / capacity)
        else:
            wait_workdays = FALLBACK_DAYS_PER_TASK * (seq or 1)
        return add_workdays(today, max(1, wait_workdays)), True

    if task.status in ACTIVE_STATUSES:
        stay = status_workdays.get(task.status)
        remaining = math.ceil(stay) if stay else FALLBACK_STATUS_WORKDAYS
        return add_workdays(today, max(1, remaining)), True

    return None, False


def estimate_hint(stats: dict) -> str:
    """给前端的一句话说明：估算依据（样本量 / 日均产能），避免"数字来源不明"。"""
    if not stats.get("capacity"):
        return f"样本不足（近 {CAPACITY_WINDOW_DAYS} 天完成 {stats.get('sample', 0)} 个），按经验值估算"
    return (
        f"按近 {CAPACITY_WINDOW_DAYS} 天完成 {stats['sample']} 个任务、"
        f"日均 {stats['capacity']:.2f} 个推算"
    )


def month_range(year: int, month: int) -> tuple[datetime, datetime]:
    """返回某月的 [起, 止) 时间边界（用于按月统计）。"""
    start = datetime(year, month, 1)
    end = datetime(year + 1, 1, 1) if month == 12 else datetime(year, month + 1, 1)
    return start, end
