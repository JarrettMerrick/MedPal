# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""自动运维作业注册表 —— 定时调度与手动执行的**唯一真源**

[新增 2026-10-16；同日增强]
==========================
系统启动时会注册近 20 个定时运维任务（备份、各类过期数据清理、磁盘与数据库巡检、
WAL 维护、离职提醒、协作需求提醒、孤儿文件安全清理…）。本模块把这批任务集中登记为
`JOBS`，并提供：

    1. `iter_jobs()`      —— 供调度器按表启动，**不再两处维护**任务清单；
    2. `build_overview()` —— 供「系统设置 → 自动运维」页面展示（含执行结果与执行计划）；
    3. `run_job()`        —— 供页面上的「立即执行」按钮手动补跑。

设计取舍：
    - **作业函数用「模块路径 + 函数名」延迟解析**（importlib），不做模块级 import。
      这些函数分散在 backup_service / orphan_cleanup_service / task_service 等模块中，
      其中 backup_service 又要 import 本模块来启动调度，模块级导入必然循环依赖。
    - **执行计划只存"被改过的"**：默认计划写在本文件的 `default_schedule`，
      用户自定义值存 system_configs（见 ops_schedule_service）—— 升级时调整默认计划
      能自动生效，不会被老配置永久冻结。
    - **执行结果只在内存中记录**（`_runtime`），跨重启丢失是刻意接受的：运维关心的是
      "这次启动后跑没跑、跑成功没有"。长期痕迹由 ops_history（一年）承担。
    - **`default_schedule` 一律按北京时间填写**，调度器时区固定 +08:00，
      因此不需要任何时区换算（详见 ops_schedule_service 的模块说明）。
    - **不再存在任何"直接删除用户数据"的自动作业**：孤儿文件清理已改为
      「扫描 → 人工审阅 → 标记 → 延迟 7 天 → 移入回收站 → 期满物理删除」，
      物理删除只发生在 `orphan_trash_purge`（只处理人工确认过且已到期的文件）。
"""

import importlib
import logging
import threading
import time
from datetime import datetime, timedelta, timezone

from sqlalchemy.orm import Session

from app.services import ops_history_service, ops_schedule_service

logger = logging.getLogger("ops_registry")

BEIJING_TZ = timezone(timedelta(hours=8))

# 作业分类（前端按此分组展示）
CATEGORY_LABELS = {
    "backup": "备份",
    "cleanup": "数据清理",
    "inspect": "运行巡检",
    "maintain": "数据库维护",
    "business": "业务提醒",
}
CATEGORY_ORDER = ["backup", "cleanup", "inspect", "maintain", "business"]

# ── 作业清单 ────────────────────────────────────────────────────────
#
# 字段：
#   id / name / category / description
#   default_schedule —— 默认执行计划（**北京时间**），见 ops_schedule_service：
#                       {"mode": "daily", "time": "00:15"}
#                       {"mode": "weekly", "weekday": 1, "time": "03:15"}
#                       {"mode": "monthly", "day": 1, "time": "10:00"}
#                       {"mode": "interval", "hours": 2}
#   allow_disable    —— 是否允许在页面上停用（False 用于"延迟删除机制的必经环节"）
#   module + func    —— 延迟解析的作业入口
#   serial           —— 是否占用全局串行锁（重量级任务，避免与备份/导出并发）
#   confirm          —— 非空则前端执行前弹二次确认（破坏性 / 重负载任务）
#   run_at_startup   —— 启动后立即先跑一次
#   effect           —— 手动执行成功后的效果说明
#
JOBS: list[dict] = [
    {
        "id": "backup_daily",
        "name": "数据库自动备份",
        "category": "backup",
        "description": "用 SQLite backup API 生成一份完整数据库副本并做完整性校验，随后按保留天数清理旧备份。",
        "default_schedule": {"mode": "daily", "time": "00:15"},
        "module": "app.services.backup_service",
        "func": "scheduled_backup",
        "serial": True,
        "effect": "生成 1 份备份文件，并按保留策略清理旧备份",
    },
    {
        "id": "disk_space_check",
        "name": "磁盘空间巡检",
        "category": "inspect",
        "description": "检查数据目录所在磁盘的可用空间，低于 20% 预警、低于 10% 向管理员发告警（SQLite 写满会直接报 database is locked）。",
        "default_schedule": {"mode": "daily", "time": "08:00"},
        "module": "app.services.backup_service",
        "func": "check_disk_space",
        "effect": "输出当前磁盘可用空间与水位判定",
    },
    {
        "id": "check_db_size",
        "name": "数据库大小巡检",
        "category": "inspect",
        "description": "检查数据库主文件大小，超过 500MB 预警、超过 1000MB 严重告警并提示执行 VACUUM。",
        "default_schedule": {"mode": "interval", "hours": 6},
        "module": "app.services.backup_service",
        "func": "check_db_size",
        "effect": "输出当前数据库大小与水位判定",
    },
    {
        "id": "monitor_wal",
        "name": "WAL 文件大小监控",
        "category": "inspect",
        "description": "高写入时段 WAL 可能暴涨，超过 50MB 立即强制 checkpoint(TRUNCATE)。",
        "default_schedule": {"mode": "interval", "hours": 2},
        "module": "app.services.backup_service",
        "func": "monitor_wal_size",
        "effect": "检查 WAL 大小，超阈值时立即回收",
    },
    {
        "id": "wal_checkpoint",
        "name": "WAL 合并回收",
        "category": "maintain",
        "description": "执行 PRAGMA wal_checkpoint(TRUNCATE)，把 WAL 内容合并回主库并截断文件，释放磁盘空间（备份完成后紧接着执行）。",
        "default_schedule": {"mode": "daily", "time": "00:30"},
        "module": "app.services.backup_service",
        "func": "checkpoint_wal",
        "effect": "立即合并 WAL 并截断 -wal 文件",
    },
    {
        "id": "vacuum_monthly",
        "name": "数据库 VACUUM 压缩",
        "category": "maintain",
        "description": "回收 SQLite 删除记录留下的空闲页，把数据库文件压缩到实际数据大小。",
        "default_schedule": {"mode": "monthly", "day": 1, "time": "10:00"},
        "module": "app.services.backup_service",
        "func": "vacuum_database",
        "serial": True,
        "confirm": "VACUUM 期间会独占数据库（系统响应变慢），并需要约 2 倍数据库大小的临时磁盘空间。建议先执行一次「数据库自动备份」。确认执行？",
        "effect": "压缩数据库文件，回收空闲空间",
    },
    {
        "id": "orphan_scan_daily",
        "name": "孤儿文件扫描（只扫描）",
        "category": "cleanup",
        "description": (
            "扫描「磁盘有、数据库无引用」的图片文件，生成待审阅清单并通知管理员。"
            "**只扫描，不删除也不移动任何文件** —— 清理必须经人工审阅确认。"
        ),
        "default_schedule": {"mode": "daily", "time": "03:15"},
        "module": "app.services.orphan_cleanup_service",
        "func": "auto_scan_job",
        "effect": "生成一个待审阅的孤儿文件批次，并站内信通知管理员",
    },
    {
        "id": "orphan_purge_due",
        "name": "孤儿文件延迟执行",
        "category": "cleanup",
        "description": (
            "把「已人工确认、且延迟期（默认 7 天）已满」的孤儿文件**移入回收站**。"
            "移入前会重新校验引用关系，已被重新引用的自动跳过。"
        ),
        "default_schedule": {"mode": "daily", "time": "04:00"},
        "allow_disable": False,
        "module": "app.services.orphan_cleanup_service",
        "func": "purge_due_marks",
        "effect": "把到期批次移入回收站（可回滚）",
    },
    {
        "id": "orphan_trash_purge",
        "name": "孤儿文件回收站清理",
        "category": "cleanup",
        "description": (
            "回收站保留期（默认 30 天）满后**真正物理删除**。"
            "全流程唯一的物理删除入口，删除后不可回滚（到期前 3 天有提醒）。"
        ),
        "default_schedule": {"mode": "daily", "time": "04:30"},
        "allow_disable": False,
        "module": "app.services.orphan_cleanup_service",
        "func": "purge_due_trash",
        "effect": "彻底删除回收站中已到期的文件（不可恢复）",
    },
    {
        "id": "orphan_purge_notice",
        "name": "孤儿文件删除前提醒",
        "category": "cleanup",
        "description": "回收站到期前 3 天提醒管理员，给出最后一次回滚机会。",
        "default_schedule": {"mode": "daily", "time": "09:00"},
        "module": "app.services.orphan_cleanup_service",
        "func": "notify_trash_due",
        "effect": "发送即将被彻底删除的提醒",
    },
    {
        "id": "clean_temp_exports",
        "name": "清理残留临时导出文件",
        "category": "cleanup",
        "description": "兜底清理响应中断/服务重启导致的临时导出文件残留（正常路径由 BackgroundTasks 自行删除）。",
        "default_schedule": {"mode": "daily", "time": "09:00"},
        "module": "app.services.temp_export_service",
        "func": "cleanup_stale_temp_files",
        "effect": "删除过期临时导出文件",
    },
    {
        "id": "clean_expired_exports",
        "name": "清理过期标识导出包",
        "category": "cleanup",
        "description": "删除超过 24 小时的标识附件导出压缩包，避免磁盘长期堆积。",
        "default_schedule": {"mode": "interval", "hours": 1},
        "module": "app.services.signage_export_service",
        "func": "cleanup_expired_exports",
        "run_at_startup": True,
        "effect": "删除过期导出压缩包",
    },
    {
        "id": "clean_orphan_chunks",
        "name": "清理未完成上传分片",
        "category": "cleanup",
        "description": "分片上传中断（关页/断网）后残留的 _chunks 会话目录，超过 24 小时视为孤儿并删除。",
        "default_schedule": {"mode": "interval", "hours": 1},
        "module": "app.services.backup_service",
        "func": "clean_orphan_chunks",
        "effect": "删除超时的上传分片目录",
    },
    {
        "id": "clean_packages",
        "name": "清理过期数据打包文件",
        "category": "cleanup",
        "description": "删除超过有效期的数据管理打包文件（zip）及其数据库记录。",
        "default_schedule": {"mode": "daily", "time": "11:00"},
        "module": "app.services.backup_service",
        "func": "clean_expired_packages",
        "effect": "删除过期打包文件",
    },
    {
        "id": "clean_blacklist",
        "name": "清理过期令牌黑名单",
        "category": "cleanup",
        "description": "清理已过期的 token 黑名单条目（刷新令牌轮换产生），避免表无限增长。",
        "default_schedule": {"mode": "daily", "time": "12:00"},
        "module": "app.services.backup_service",
        "func": "clean_expired_blacklist",
        "effect": "删除过期黑名单条目",
    },
    {
        "id": "prune_rate_limits",
        "name": "清理过期限流记录",
        "category": "cleanup",
        "description": "清理登录限流表中的过期记录（限流状态已改为数据库存储）。",
        "default_schedule": {"mode": "interval", "hours": 1},
        "module": "app.services.backup_service",
        "func": "prune_rate_limits_job",
        "effect": "删除过期限流记录",
    },
    {
        "id": "clean_notifications",
        "name": "清理过期站内信",
        "category": "cleanup",
        "description": "站内信收件记录保留策略：已读 30 天、未读 90 天；同时删除已无收件人的孤立消息主体。",
        "default_schedule": {"mode": "daily", "time": "02:00"},
        "module": "app.services.backup_service",
        "func": "clean_old_notifications",
        "confirm": "将永久删除超过保留期的站内信记录（已读 30 天 / 未读 90 天），删除后不可恢复。确认执行？",
        "effect": "删除过期站内信与孤立消息",
    },
    {
        "id": "clean_ops_history",
        "name": "清理过期运维台账",
        "category": "cleanup",
        "description": "删除超过一年（365 天）的运维台账记录，防止台账表无限增长。",
        "default_schedule": {"mode": "monthly", "day": 1, "time": "11:40"},
        "module": "app.services.ops_history_service",
        "func": "cleanup_job",
        "confirm": "将永久删除 365 天前的运维台账记录（不可恢复）。确认执行？",
        "effect": "删除一年前的运维台账",
    },
    {
        "id": "clean_audit_logs",
        "name": "清理过期审计日志",
        "category": "cleanup",
        "description": "删除 90 天前的操作审计记录，防止审计表无限增长（运维台账另有一年保留，不受影响）。",
        "default_schedule": {"mode": "monthly", "day": 1, "time": "11:30"},
        "module": "app.services.backup_service",
        "func": "clean_old_audit_logs",
        "confirm": "将永久删除 90 天前的审计日志（不可恢复）。若单位有审计留存要求，请勿执行。确认执行？",
        "effect": "删除 90 天前的审计日志",
    },
    {
        "id": "clean_reg_history",
        "name": "清理过期制度历史版本",
        "category": "cleanup",
        "description": "制度每次修改都会存一份完整历史快照（含正文），仅清理 3 年前的版本，防止表无限膨胀。",
        "default_schedule": {"mode": "daily", "time": "03:30"},
        "module": "app.services.backup_service",
        "func": "clean_old_regulation_history",
        "effect": "删除 3 年前的制度历史版本",
    },
    {
        "id": "task_reminders_daily",
        "name": "协作需求每日提醒",
        "category": "business",
        "description": "扫描协作需求：停留「排队中」满 15 个工作日仍未开工、已超过需求时间仍未安装完成的，向品牌部与关联人发提醒。",
        "default_schedule": {"mode": "daily", "time": "09:00"},
        "module": "app.services.task_service",
        "func": "scheduled_task_reminders",
        "effect": "发送任务停留过久 / 逾期提醒",
    },
    {
        "id": "notify_resigned_accounts",
        "name": "离职保留期提醒",
        "category": "business",
        "description": "离职满保留期（默认 180 天）后，档案按策略仅保留统计，并私信超管提醒手动删除其登录账号（同一员工只提醒一次）。",
        "default_schedule": {"mode": "daily", "time": "09:30"},
        "module": "app.services.backup_service",
        "func": "notify_resigned_accounts",
        "effect": "提醒超管清理离职人员账号",
    },
    {
        "id": "clean_rejected_design_files",
        "name": "退回设计文件保留期治理",
        "category": "business",
        "description": "被退回的设计文件保留 90 天后自动降质（PDF 转首页图片、图片压缩，均 ≤1MB）；满 365 天删除文件与附件记录，仅保留设计文件审核历史。",
        "default_schedule": {"mode": "daily", "time": "04:10"},
        "module": "app.services.task_file_retention",
        "func": "run_rejected_design_file_cleanup",
        "effect": "压缩/清理超期的被退回设计文件",
    },
]

_JOB_INDEX = {job["id"]: job for job in JOBS}

# ── 执行结果（内存态） ────────────────────────────────────────────────
#
# 只保留每个作业的**最近一次**执行结果。定时执行由 APScheduler 监听器写入，
# 手动执行由 run_job() 写入 —— 两者共用同一份记录，因此页面上的「上次执行」
# 反映的是真实的最近一次（不论是定时跑的还是刚手动跑的）。
_lock = threading.Lock()
_runtime: dict[str, dict] = {}
# [调整 2026-10-21] 正在执行的作业：job_id -> 开始时间（time.monotonic）。
# 原先是 set，只记「在跑」不记「跑了多久」，线程一旦卡死就永久占位，
# 页面只能看到「正在执行中」并一直 400，直到重启进程。
_running: dict[str, float] = {}

# [新增 2026-10-21] 作业锁僵死阈值：超过该时长仍未结束，视为线程卡死/未回收，
# 自动释放占位（仅释放锁，不杀线程），让管理员可以重新触发。
RUNNING_STALE_SECONDS = 30 * 60
# 记录「本次进程内是否已为某作业写过定时执行台账」，避免 APScheduler 事件
# 与包装函数重复写同一条（两者都会触发，只取其一）
_history_written: set[str] = set()


def iter_jobs() -> list[dict]:
    """按分类顺序返回作业清单"""
    def sort_key(job: dict) -> tuple:
        idx = CATEGORY_ORDER.index(job["category"]) if job["category"] in CATEGORY_ORDER else 99
        return (idx, job["id"])
    return sorted(JOBS, key=sort_key)


def get_job(job_id: str) -> dict | None:
    return _JOB_INDEX.get(job_id)


def resolve_callable(job: dict):
    """按「模块路径 + 函数名」解析作业入口（延迟导入，避免循环依赖）"""
    module = importlib.import_module(job["module"])
    func = getattr(module, job["func"], None)
    if func is None or not callable(func):
        raise RuntimeError(f"作业 {job['id']} 的执行入口不存在: {job['module']}.{job['func']}")
    return func


def resolve_scheduled_callable(job: dict):
    """返回**供调度器注册**的作业入口。

    [安全 2026-12-09] 两处修正：
      1) serial 作业的定时注册也要走串行锁 —— 原先调度器直接注册裸函数，
         串行锁只在手动执行分支（run_job）里加，定时备份 / 定时 VACUUM 会与
         手动执行、导出打包并发争抢 SQLite 写锁（database is locked / 500）。
         锁是 RLock（见 task_queue），同一线程内的嵌套加锁不会自锁。
      2) 记录开始时刻，供事件监听器回填真实耗时 —— 原先定时执行的
         duration_ms 恒为 0，自动运维页看不出任务变慢。
    """
    func = resolve_callable(job)
    job_id = job["id"]

    def _runner(*args, **kwargs):
        _mark_auto_start(job_id)
        if job.get("serial"):
            from app.services.task_queue import run_serial
            return run_serial(func, *args, **kwargs)
        return func(*args, **kwargs)

    _runner.__name__ = f"scheduled_{job_id}"
    return _runner


# 定时执行的开始时刻（monotonic），由监听器在事件到达时换算为耗时
_auto_started: dict[str, float] = {}


def _mark_auto_start(job_id: str) -> None:
    with _lock:
        _auto_started[job_id] = time.monotonic()


def _pop_auto_duration_ms(job_id: str) -> int:
    """取走并清掉该作业本次定时执行的耗时（毫秒）；无记录返回 0。"""
    with _lock:
        started = _auto_started.pop(job_id, None)
    if started is None:
        return 0
    return int((time.monotonic() - started) * 1000)


def record_run(job_id: str, success: bool, message: str = "", duration_ms: int = 0) -> None:
    """记录一次执行结果（供调度器监听器与手动执行共用）"""
    with _lock:
        _runtime[job_id] = {
            "last_run_at": datetime.now(timezone.utc).isoformat(),
            "success": bool(success),
            "message": message or "",
            "duration_ms": int(duration_ms),
        }


# 结果字典的字段 → 中文标签（把作业返回值渲染成人话）
_RESULT_LABELS = {
    "backup_file": "备份文件", "orphans": "孤儿文件", "freed_mb": "释放空间(MB)",
    "chunks": "孤儿分片目录", "packages": "打包文件", "blacklist": "黑名单条目",
    "rate_limits": "限流记录", "read_msgs": "已读消息", "unread_msgs": "未读消息",
    "orphan_msgs": "孤立消息", "history": "历史版本", "exports": "导出包",
    "idle": "停留过久任务", "overdue": "已逾期任务", "notified": "已提醒人数",
    "db_size_mb": "数据库大小(MB)", "wal_size_mb": "WAL 大小(MB)",
    "triggered": "已触发回收", "free_gb": "可用(GB)", "total_gb": "总容量(GB)",
    "used_pct": "已用(%)", "level": "判定", "ok": "结果",
    "candidates": "扫描候选", "batches": "批次", "moved": "移入回收站",
    "blocked": "复核拦截", "purged": "彻底删除", "retention_days": "保留天数",
}


def _humanize_value(value) -> str:
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, float):
        return f"{value:.1f}"
    return str(value)


def summarize_result(result) -> str:
    """把作业返回值转成一句中文结果说明"""
    if result is None:
        return "执行完成"
    if isinstance(result, dict):
        if result.get("success") is False or result.get("ok") is False:
            return f"失败：{result.get('error') or '执行未成功'}"
        parts = [
            f"{_RESULT_LABELS.get(k, k)} {_humanize_value(v)}"
            for k, v in result.items()
            if (isinstance(v, (int, float, bool)) or (isinstance(v, str) and v)) and k != "ok"
        ]
        return "，".join(parts[:4]) if parts else "执行完成"
    return str(result)


def run_job(job_id: str, operator: str | None = None) -> dict:
    """手动执行一个运维作业。

    与定时执行走同一入口，因此执行结果同样会反映到「上次执行」上。
    同一作业正在执行时直接返回失败（避免重复点击把备份/清理并发跑两遍）。
    执行结果同时写入运维台账（保留一年）。
    """
    job = get_job(job_id)
    if job is None:
        raise KeyError(f"未知的运维作业：{job_id}")

    now = time.monotonic()
    with _lock:
        # [新增 2026-10-21] 自动释放僵死占位：线程卡死时 finally 可能永远不执行，
        # 不清理会让该作业永久无法再触发（线上曾出现备份卡住 → 一直 400）。
        for stale_id, started_at in list(_running.items()):
            if now - started_at <= RUNNING_STALE_SECONDS:
                continue
            _running.pop(stale_id, None)
            stale_name = (get_job(stale_id) or {}).get("name", stale_id)
            logger.warning(
                "运维作业锁僵死自动释放 job=%s name=%s 已运行 %.0f 分钟（线程可能卡死，"
                "请在容器内用 py-spy/gdb 排查或重启服务）",
                stale_id, stale_name, (now - started_at) / 60,
            )

        if job_id in _running:
            elapsed = int(now - _running[job_id])
            return {
                "job_id": job_id, "name": job["name"], "success": False,
                "message": f"「{job['name']}」正在执行中（已运行 {elapsed} 秒），请稍后重试",
                "duration_ms": 0, "source": "manual",
            }
        _running[job_id] = now

    started = time.monotonic()
    result = None
    error = ""
    success = True
    try:
        func = resolve_callable(job)
        if job.get("serial"):
            # 重量级任务与备份/导出共用串行锁，避免 SQLite 写锁争用
            from app.services.task_queue import run_serial
            result = run_serial(func)
        else:
            result = func()
    except Exception as exc:
        success = False
        error = f"{type(exc).__name__}: {exc}"
        logger.error(f"手动执行运维作业失败 job={job_id} operator={operator}", exc_info=True)
    finally:
        with _lock:
            _running.pop(job_id, None)

    duration_ms = int((time.monotonic() - started) * 1000)
    message = error if error else summarize_result(result)
    record_run(job_id, success, message, duration_ms)
    _write_history(job, success, message, duration_ms, source="manual", operator=operator)

    if success:
        logger.info(
            f"手动执行运维作业完成 job={job_id} operator={operator} 耗时 {duration_ms}ms：{message}",
        )
    return {
        "job_id": job_id,
        "name": job["name"],
        "success": success,
        "message": message,
        "duration_ms": duration_ms,
        "effect": job.get("effect", ""),
        "source": "manual",
        "operator": operator,
    }


def _write_history(
    job: dict, success: bool, message: str, duration_ms: int,
    *, source: str, operator: str | None = None,
) -> None:
    """写运维台账（自建会话；失败不影响业务）"""
    from app.database import SessionLocal

    db = None
    try:
        db = SessionLocal()
        ops_history_service.record(
            db, job["id"], source=source, operator=operator or "system",
            success=success, summary=f"{job['name']}：{message}",
            detail={"job_id": job["id"], "name": job["name"], "result": message},
            duration_ms=duration_ms, job_id=job["id"],
        )
    except Exception:
        logger.warning("写运维台账失败 job=%s（已忽略）", job.get("id"), exc_info=True)
    finally:
        if db is not None:
            db.close()


# ── 调度器事件监听：记录定时执行结果 ──────────────────────────────────

def attach_scheduler_listener(scheduler) -> None:
    """挂载 APScheduler 事件监听器，把定时执行结果写入 _runtime 与运维台账。

    没有这一步，页面上的「上次执行」永远是空的 —— APScheduler 自身只记
    `last_run_time`（时间），不记成功失败；而运维最需要知道的恰恰是「上次跑成功了没有」。
    """
    from apscheduler.events import EVENT_JOB_ERROR, EVENT_JOB_EXECUTED, EVENT_JOB_MISSED

    def _job_id_of(event) -> str:
        return str(getattr(event.job_id, "id", event.job_id))

    def _on_executed(event):
        job_id = _job_id_of(event)
        duration = _pop_auto_duration_ms(job_id)
        record_run(job_id, True, "定时执行完成", duration)
        _after_auto_run(job_id, True, "定时执行完成")

    def _on_error(event):
        job_id = _job_id_of(event)
        duration = _pop_auto_duration_ms(job_id)
        detail = (
            f"{type(event.exception).__name__}: {event.exception}"
            if event.exception else "未知异常"
        )
        record_run(job_id, False, f"定时执行失败：{detail}", duration)
        _after_auto_run(job_id, False, f"定时执行失败：{detail}")
        logger.error(f"定时作业执行失败 job={job_id}: {detail}")

    def _on_missed(event):
        job_id = _job_id_of(event)
        _pop_auto_duration_ms(job_id)
        record_run(job_id, False, "因服务停机错过本次执行")
        _after_auto_run(job_id, False, "因服务停机错过本次执行")

    scheduler.add_listener(_on_executed, EVENT_JOB_EXECUTED)
    scheduler.add_listener(_on_error, EVENT_JOB_ERROR)
    scheduler.add_listener(_on_missed, EVENT_JOB_MISSED)


def _after_auto_run(job_id: str, success: bool, message: str) -> None:
    """定时执行结束后的收尾：补耗时并写台账（每个作业每轮只写一次）"""
    job = get_job(job_id)
    if job is None:
        return
    with _lock:
        if job_id in _history_written:
            return
        _history_written.add(job_id)
        duration = (_runtime.get(job_id) or {}).get("duration_ms") or 0
    _write_history(job, success, message, duration, source="auto", operator="system")
    with _lock:
        _history_written.discard(job_id)


# ── 对外视图 ──────────────────────────────────────────────────────────

def _fmt_bj(dt) -> str | None:
    """调度器时间（北京时区 aware）→ 北京时间字符串"""
    if dt is None:
        return None
    if getattr(dt, "tzinfo", None) is None:
        dt = dt.replace(tzinfo=BEIJING_TZ)
    return dt.astimezone(BEIJING_TZ).strftime("%Y-%m-%d %H:%M:%S")


def _scheduler_jobs() -> list:
    try:
        from app.services.backup_service import scheduler
        if not getattr(scheduler, "running", False):
            return []
        return list(scheduler.get_jobs())
    except Exception as exc:  # 调度器异常不应让整个页面报错
        logger.warning(f"读取调度器作业状态失败：{exc}")
        return []


def build_overview(db: Session | None = None) -> dict:
    """自动运维总览：作业清单 + 执行状态 + 执行计划（默认值/自定义值）"""
    sched_map = {j.id: j for j in _scheduler_jobs()}
    overrides = ops_schedule_service.load_overrides(db) if db is not None else {}
    with _lock:
        runtime = {k: dict(v) for k, v in _runtime.items()}

    items = []
    for job in iter_jobs():
        rt = runtime.get(job["id"], {})
        sched = sched_map.get(job["id"])
        schedule = ops_schedule_service.get_effective(db, job, overrides)
        default = dict(job.get("default_schedule") or {})
        default.setdefault("enabled", True)
        enabled = schedule.get("enabled", True)
        items.append({
            "id": job["id"],
            "name": job["name"],
            "category": job["category"],
            "category_label": CATEGORY_LABELS.get(job["category"], job["category"]),
            "description": job["description"],
            "schedule": schedule,
            "schedule_text": ops_schedule_service.describe(schedule),
            "default_schedule": default,
            "default_schedule_text": ops_schedule_service.describe(default),
            "is_customized": job["id"] in overrides,
            "allow_disable": bool(job.get("allow_disable", True)),
            "enabled": enabled,
            "manual": True,
            "confirm": job.get("confirm"),
            "effect": job.get("effect", ""),
            "scheduled": sched is not None,
            "next_run_at": _fmt_bj(sched.next_run_time) if sched else None,
            "last_run_at": rt.get("last_run_at"),
            "last_success": rt.get("success"),
            "last_message": rt.get("message", ""),
            "last_duration_ms": rt.get("duration_ms"),
        })

    return {
        "jobs": items,
        "scheduler_running": bool(sched_map),
        "job_count": len(items),
        "timezone_note": "执行计划与下次执行时间均为北京时间",
    }


def health_snapshot() -> dict:
    """运行健康快照（只读取，不触发任何作业、不发通知）"""
    import os
    import shutil

    from app.config import DATA_ROOT, settings
    from app.services.backup_service import (
        BACKUP_DIR, DB_SIZE_CRITICAL_MB, DB_SIZE_WARNING_MB, WAL_SIZE_THRESHOLD,
    )

    db_path = str(settings.database_url).replace("sqlite:///", "")
    db_size = os.path.getsize(db_path) if os.path.exists(db_path) else 0
    db_size_mb = round(db_size / 1024 / 1024, 2)
    db_level = (
        "critical" if db_size_mb > DB_SIZE_CRITICAL_MB
        else "warning" if db_size_mb > DB_SIZE_WARNING_MB
        else "normal"
    )

    wal_path = f"{db_path}-wal"
    wal_size = os.path.getsize(wal_path) if os.path.exists(wal_path) else 0
    wal_size_mb = round(wal_size / 1024 / 1024, 2)

    try:
        usage = shutil.disk_usage(str(DATA_ROOT))
        free_gb = round(usage.free / 1024 ** 3, 2)
        total_gb = round(usage.total / 1024 ** 3, 2)
        used_pct = round((usage.total - usage.free) / usage.total * 100, 1) if usage.total else 0.0
        disk_level = "critical" if used_pct > 90 else "warning" if used_pct > 80 else "normal"
    except Exception as exc:
        logger.warning(f"读取磁盘信息失败：{exc}")
        free_gb = total_gb = 0.0
        used_pct = 0.0
        disk_level = "normal"

    backups = sorted(BACKUP_DIR.glob("backup_*.db"), reverse=True) if BACKUP_DIR.exists() else []
    last_backup = backups[0] if backups else None
    last_backup_at = None
    if last_backup is not None:
        last_backup_at = datetime.fromtimestamp(
            last_backup.stat().st_mtime, tz=BEIJING_TZ,
        ).strftime("%Y-%m-%d %H:%M:%S")

    # 孤儿清理待办（页面概览卡片用；表可能尚未创建，做兜底）
    orphan = {"pending_review": 0, "marked": 0, "quarantined": 0}
    try:
        from app.database import SessionLocal
        from app.models.ops import (
            BATCH_MARKED, BATCH_REVIEWING, OrphanCleanupBatch, OrphanCleanupItem,
            ITEM_QUARANTINED, ITEM_MARKED,
        )
        from sqlalchemy import func

        db = SessionLocal()
        try:
            orphan["pending_review"] = (
                db.query(func.count(OrphanCleanupBatch.id))
                .filter(OrphanCleanupBatch.status == BATCH_REVIEWING).scalar() or 0
            )
            orphan["marked"] = (
                db.query(func.count(OrphanCleanupItem.id))
                .filter(OrphanCleanupItem.status == ITEM_MARKED).scalar() or 0
            )
            orphan["quarantined"] = (
                db.query(func.count(OrphanCleanupItem.id))
                .filter(OrphanCleanupItem.status == ITEM_QUARANTINED).scalar() or 0
            )
            _ = BATCH_MARKED
        finally:
            db.close()
    except Exception as exc:
        logger.debug("读取孤儿清理待办失败（已忽略）: %s", exc)

    return {
        "db_size_mb": db_size_mb,
        "db_level": db_level,
        "db_level_label": {"normal": "正常", "warning": "需关注", "critical": "严重"}[db_level],
        "wal_size_mb": wal_size_mb,
        "wal_threshold_mb": round(WAL_SIZE_THRESHOLD / 1024 / 1024, 1),
        "disk_free_gb": free_gb,
        "disk_total_gb": total_gb,
        "disk_used_pct": used_pct,
        "disk_level": disk_level,
        "disk_level_label": {"normal": "正常", "warning": "需关注", "critical": "严重"}[disk_level],
        "backup_count": len(backups),
        "backup_retention_days": settings.backup_max_count,
        "last_backup_at": last_backup_at,
        "last_backup_file": last_backup.name if last_backup else None,
        "scheduler_running": bool(_scheduler_jobs()),
        "job_count": len(JOBS),
        "orphan": orphan,
    }