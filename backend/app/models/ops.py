# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""自动运维模型（孤儿图片安全清理 + 运维台账）

[新增 2026-10-16] 背景
======================
原「孤儿图片清理」是每日 03:15 无人参与的自动任务，直接 `file.unlink()` **物理删除**；
而 `uploads/` **不在备份范围内**，一旦判定错误即永久丢失（代码注释里已记录过一次
因 `build_referenced_set` 漏登记字段造成的真实误删）。本模块承载改造后的
"扫描 → 人工审阅 → 标记 → 延迟 7 天 → 移入回收站 → 期满物理删除"流程，
并新增保留一年的运维台账。

四张表：
    orphan_cleanup_batch   清理批次（扫描一次 = 一个批次；承载各阶段统计与到期时间）
    orphan_cleanup_item    批次内的文件明细（每个文件一行，审阅与回滚的最小单位）
    orphan_ignore_path     永久忽略清单（人工判定"不是孤儿"的路径，可设置是否默认不再列出）
    ops_history            运维台账（自动 + 手动 + 孤儿清理各步骤，保留一年）

设计取舍：
- **"删除"分两段**：标记（只改数据库状态，文件留在原处）→ 移入回收站（移动，非 unlink）
  → 期满才真正物理删除。因此"回收站"目录本身就是回滚依据（`trash_rel_path`），
  不依赖任何快照或备份（`uploads/` 本来就没有备份）。
- **批次明细落库而非只在内存**：审阅可能跨天、跨重启，"哪些文件被我排除过"必须可靠；
  且明细要留档一年供审计。
- **忽略清单与批次明细分开**：批次明细是"这一次扫描的结果"，忽略清单是"跨越所有批次的
  长期判断"。下次扫描时若把历史排除项重新列出来，会让审阅页越用越吵。
- 到期时间存**绝对时间**（mark_due_at / purge_due_at）而不是"剩余天数"，避免
  调度器停摆期间倒计时错乱、也便于用一条 SQL 找出所有到期项。
"""

from sqlalchemy import (
    Boolean, Column, DateTime, Index, Integer, String, Text,
)

from app.database import Base
from app.utils import utc_now


# ── 状态常量（英文短码入库，展示名在前端映射） ────────────────────────

# 批次状态
BATCH_REVIEWING = "reviewing"   # 待审阅：扫描完成，等待人工勾选确认
BATCH_MARKED = "marked"         # 已标记：已确认待清理，进入 7 天延迟期
BATCH_DONE = "done"             # 已执行：标记项已全部移入回收站
BATCH_PARTIAL = "partial"       # 部分执行：部分移入回收站、部分被"引用复核"拦截或恢复
BATCH_CANCELLED = "cancelled"   # 已取消：撤销标记，批次结束

BATCH_STATUS_LABELS = {
    BATCH_REVIEWING: "待审阅",
    BATCH_MARKED: "已标记待清理",
    BATCH_DONE: "已执行",
    BATCH_PARTIAL: "部分执行",
    BATCH_CANCELLED: "已取消",
}

# 文件明细状态
ITEM_PENDING = "pending"           # 待审阅
ITEM_EXCLUDED = "excluded"         # 已排除（人工判定不是孤儿）
ITEM_MARKED = "marked"             # 已标记，延迟期内（可撤销）
ITEM_QUARANTINED = "quarantined"   # 已移入回收站（可回滚）
ITEM_PURGED = "purged"             # 已彻底删除（不可回滚）
ITEM_RESTORED = "restored"         # 已回滚到原位置

ITEM_STATUS_LABELS = {
    ITEM_PENDING: "待审阅",
    ITEM_EXCLUDED: "已排除",
    ITEM_MARKED: "已标记待清理",
    ITEM_QUARANTINED: "回收站中",
    ITEM_PURGED: "已彻底删除",
    ITEM_RESTORED: "已恢复",
}

# 文件类型（决定回收站内的存放位置与展示）
ITEM_KIND_MAIN = "main"    # 正式图
ITEM_KIND_THUMB = "thumb"  # 缩略图 thumb_*
ITEM_KIND_ORIG = "orig"    # 原始副本 orig_*

ITEM_KIND_LABELS = {
    ITEM_KIND_MAIN: "正式图",
    ITEM_KIND_THUMB: "缩略图",
    ITEM_KIND_ORIG: "原始副本",
}


class OrphanCleanupBatch(Base):
    """孤儿图片清理批次"""

    __tablename__ = "orphan_cleanup_batch"

    id = Column(Integer, primary_key=True, autoincrement=True)
    batch_no = Column(String(32), unique=True, nullable=False, index=True,
                      comment="批次号，如 OC-20261016-001")

    status = Column(String(20), nullable=False, default=BATCH_REVIEWING, index=True,
                    comment="reviewing/marked/done/partial/cancelled")

    # ── 扫描阶段 ──
    total_count = Column(Integer, nullable=False, default=0, comment="扫描命中文件数")
    total_bytes = Column(Integer, nullable=False, default=0, comment="扫描命中总字节")
    scanned_at = Column(DateTime, nullable=False, default=utc_now)
    scanned_by = Column(String(64), nullable=True, comment="触发扫描的账号；定时扫描为 system")
    scan_source = Column(String(16), nullable=False, default="manual",
                         comment="manual 手动 / auto 定时扫描")
    # 扫描时的安全阀信息：引用集合大小与"新文件保护期"跳过数，
    # 供审阅时判断"这次扫描的判定依据是否可疑"（如引用集合突然变小 = 有字段漏登记）
    referenced_count = Column(Integer, nullable=False, default=0, comment="扫描时引用集合大小")
    skipped_by_age = Column(Integer, nullable=False, default=0, comment="因新文件保护期跳过数")
    suspicious_dirs = Column(Text, nullable=True, comment="命中目录级异常保护的目录（JSON）")

    # ── 标记阶段 ──
    marked_count = Column(Integer, nullable=False, default=0)
    marked_bytes = Column(Integer, nullable=False, default=0)
    marked_at = Column(DateTime, nullable=True)
    marked_by = Column(String(64), nullable=True)
    grace_days = Column(Integer, nullable=False, default=7, comment="延迟期（自然日）")
    mark_due_at = Column(DateTime, nullable=True, index=True, comment="延迟期到期时间")

    # ── 执行阶段（移入回收站）──
    executed_at = Column(DateTime, nullable=True)
    executed_by = Column(String(64), nullable=True, comment="触发执行的人；到期自动执行为 system")
    purged_count = Column(Integer, nullable=False, default=0, comment="已移入回收站数量")
    purged_bytes = Column(Integer, nullable=False, default=0)
    blocked_count = Column(Integer, nullable=False, default=0,
                           comment="执行前引用复核拦截数（已被重新引用，未执行清理）")
    trash_days = Column(Integer, nullable=False, default=30, comment="回收站保留期（自然日）")
    purge_due_at = Column(DateTime, nullable=True, index=True, comment="回收站物理删除到期时间")

    # ── 回滚与提醒 ──
    restored_count = Column(Integer, nullable=False, default=0)
    notice_sent_at = Column(DateTime, nullable=True, comment="回收站到期前提醒已发送时间")

    remark = Column(Text, nullable=True, comment="备注（人工说明，如为何整批排除）")

    created_at = Column(DateTime, nullable=False, default=utc_now)
    updated_at = Column(DateTime, nullable=False, default=utc_now, onupdate=utc_now)


class OrphanCleanupItem(Base):
    """批次内的孤儿文件明细（审阅、标记、回滚的最小单位）"""

    __tablename__ = "orphan_cleanup_item"
    __table_args__ = (
        # 同一批次内同一路径只能出现一次：扫描重复写会让"标记/回滚"出现歧义
        Index("uq_orphan_item_batch_path", "batch_id", "rel_path", unique=True),
        Index("ix_orphan_item_batch_status", "batch_id", "status"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    batch_id = Column(Integer, nullable=False, index=True)
    rel_path = Column(String(512), nullable=False, comment="相对 uploads 的路径")
    group_dir = Column(String(128), nullable=True, index=True,
                       comment="所属目录（uploads 下第一级），用于按目录分组审阅")
    kind = Column(String(12), nullable=False, default=ITEM_KIND_MAIN)
    size_bytes = Column(Integer, nullable=False, default=0)
    file_mtime = Column(DateTime, nullable=True, comment="文件修改时间（保护期判定依据）")
    suspicious = Column(Boolean, nullable=False, default=False,
                        comment="是否命中目录级异常保护（前端默认不勾选，需人工判断）")

    status = Column(String(16), nullable=False, default=ITEM_PENDING, index=True)
    trash_rel_path = Column(String(512), nullable=True,
                            comment="移入回收站后的相对路径（回滚依据）")

    excluded_at = Column(DateTime, nullable=True)
    marked_at = Column(DateTime, nullable=True)
    quarantined_at = Column(DateTime, nullable=True)
    purged_at = Column(DateTime, nullable=True)
    restored_at = Column(DateTime, nullable=True)

    operated_by = Column(String(64), nullable=True, comment="最近一次操作的账号")
    remark = Column(Text, nullable=True, comment="操作说明（如「复核拦截：已被引用」）")

    created_at = Column(DateTime, nullable=False, default=utc_now)


class OrphanIgnorePath(Base):
    """永久忽略清单：人工判定"不是孤儿"的路径，后续扫描默认不再列出。

    与批次里的"排除"区别：批次排除只作用于该批次；本表是跨批次的长期判断。
    """

    __tablename__ = "orphan_ignore_path"

    id = Column(Integer, primary_key=True, autoincrement=True)
    rel_path = Column(String(512), unique=True, nullable=False, index=True)
    reason = Column(Text, nullable=True, comment="忽略原因")
    created_by = Column(String(64), nullable=True)
    created_at = Column(DateTime, nullable=False, default=utc_now)


class OpsHistory(Base):
    """运维台账（自动 + 手动 + 孤儿清理各步骤），保留一年。

    与 audit_logs（ModificationHistory，90 天自动清理）的关系：
    本表是**运维专账**，独立保留一年，不会被审计日志的 90 天策略删除。
    """

    __tablename__ = "ops_history"
    __table_args__ = (
        Index("ix_ops_history_created", "created_at"),
        # 命名注意：action 列本身带 index=True，其自动索引名就是 ix_ops_history_action，
        # 组合索引不能再用同名（会造成 CREATE INDEX 冲突，建表直接失败）。
        Index("ix_ops_history_action_time", "action", "created_at"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    source = Column(String(16), nullable=False, default="manual",
                    comment="auto 定时 / manual 手动 / scan 扫描（孤儿清理流程）")
    action = Column(String(48), nullable=False, index=True,
                    comment="动作码：job id 或 orphan_scan/orphan_mark/orphan_execute/orphan_restore…")
    job_id = Column(String(48), nullable=True, index=True, comment="关联的运维作业 id")
    batch_id = Column(Integer, nullable=True, index=True, comment="关联的孤儿清理批次")
    operator = Column(String(64), nullable=True, comment="操作账号；定时执行为 system")
    success = Column(Boolean, nullable=False, default=True)
    summary = Column(Text, nullable=True, comment="一句话结果说明")
    detail = Column(Text, nullable=True, comment="结构化明细（JSON 字符串）")
    duration_ms = Column(Integer, nullable=True)
    created_at = Column(DateTime, nullable=False, default=utc_now)
