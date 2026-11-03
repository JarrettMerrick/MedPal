# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""运维作业执行计划的**自定义**与解析

[新增 2026-10-16] 需求：自动运维执行计划支持用户自定义执行时间和执行周期。

存储：
    覆盖值写入 `system_configs`，key = `ops_schedule:<job_id>`，值为 JSON。
    默认值仍来自 `ops_registry.JOBS` 的 `default_schedule` —— 配置表只存"被改过的"，
    这样升级版本时新增/调整的默认计划能自动生效，不会被老配置永久冻结。

时区：
    调度器固定在 **北京时间（UTC+8 固定偏移）**，因此本模块的 time/weekday/day
    与 APScheduler 的 cron 字段一一对应、**不需要任何时区换算**，这是本设计的关键。
    早先的写法把 cron 按 UTC 填写（hour=16 表示北京 00:15），一旦允许用户自定义
    就会出现"每月 1 日 00:15"这类跨日倒推（UTC 会落到上月最后一天）无法用普通 cron
    表达的问题；改为固定 +08:00 后用户填什么就是什么，且中国无夏令时，无歧义。

支持的计划形态（够覆盖现有全部作业）：
    daily     每天 HH:mm
    weekly    每周 X HH:mm
    monthly   每月 D 日 HH:mm（D 限制 1–28，避免 29–31 在小月被跳过）
    interval  每 N 小时（1–168）

约束：
    注册表中 `allow_disable=False` 的作业（孤儿清理的"到期执行"与"回收站清理"）
    **只允许改时间、不允许关闭** —— 关闭它们会让"延迟 7 天自动删除"永远不发生。
"""

import json
import logging
from datetime import timedelta, timezone

from sqlalchemy.orm import Session

from app.models.system_config import SystemConfig
from app.services.system_config_service import update_config

logger = logging.getLogger(__name__)

SCHEDULE_KEY_PREFIX = "ops_schedule:"

# 调度器时区：北京时间（固定 +08:00，中国无夏令时）
BEIJING_TZ = timezone(timedelta(hours=8))

WEEKDAY_LABELS = {1: "周一", 2: "周二", 3: "周三", 4: "周四", 5: "周五", 6: "周六", 7: "周日"}

MODES = ("daily", "weekly", "monthly", "interval")


def _parse_time(value: str) -> tuple[int, int]:
    """解析 HH:mm，返回 (hour, minute)"""
    parts = str(value or "").strip().split(":")
    if len(parts) != 2 or not all(p.isdigit() for p in parts):
        raise ValueError("时间格式应为 HH:mm（如 00:15）")
    hour, minute = int(parts[0]), int(parts[1])
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ValueError("时间超出范围（00:00 – 23:59）")
    return hour, minute


def normalize(schedule: dict | None) -> dict:
    """校验并规范化计划；不合规抛 ValueError"""
    if not isinstance(schedule, dict):
        raise ValueError("执行计划格式不正确")

    mode = schedule.get("mode")
    if mode not in MODES:
        raise ValueError(f"不支持的周期类型：{mode}")

    result: dict = {"mode": mode, "enabled": bool(schedule.get("enabled", True))}

    if mode == "interval":
        try:
            hours = int(schedule.get("hours"))
        except (TypeError, ValueError):
            raise ValueError("间隔小时数必须是整数")
        if not (1 <= hours <= 168):
            raise ValueError("间隔小时数应在 1–168 之间")
        result["hours"] = hours
        return result

    hour, minute = _parse_time(schedule.get("time", ""))
    result["time"] = f"{hour:02d}:{minute:02d}"

    if mode == "weekly":
        try:
            weekday = int(schedule.get("weekday"))
        except (TypeError, ValueError):
            raise ValueError("请选择星期几")
        if not (1 <= weekday <= 7):
            raise ValueError("星期取值应在 1–7 之间（1=周一）")
        result["weekday"] = weekday
    elif mode == "monthly":
        try:
            day = int(schedule.get("day"))
        except (TypeError, ValueError):
            raise ValueError("请选择每月第几天")
        if not (1 <= day <= 28):
            raise ValueError("日期应在 1–28 之间（限制在 28 以内，避免小月被跳过）")
        result["day"] = day

    return result


def describe(schedule: dict) -> str:
    """把计划渲染成中文说明"""
    mode = schedule.get("mode")
    enabled = schedule.get("enabled", True)
    hours = schedule.get("hours")
    if mode == "interval":
        text = f"每 {hours} 小时"
    elif mode == "daily":
        text = f"每日 {schedule.get('time')}"
    elif mode == "weekly":
        # 用完整标签（「每周三 02:30」）；此前只取标签末字，渲染成「每三 02:30」
        weekday_label = WEEKDAY_LABELS.get(schedule.get("weekday"), "周?")
        text = f"每{weekday_label} {schedule.get('time')}"
    elif mode == "monthly":
        text = f"每月 {schedule.get('day')} 日 {schedule.get('time')}"
    else:
        text = "未设置"
    return text if enabled else f"{text}（已停用）"


def build_trigger_kwargs(schedule: dict) -> tuple[str, dict]:
    """计划 → (APScheduler 触发器类型, 关键字参数)

    调度器时区已是北京时间，因此这里不做任何时区换算。
    """
    mode = schedule["mode"]
    if mode == "interval":
        return "interval", {"hours": int(schedule["hours"])}

    hour, minute = _parse_time(schedule["time"])
    if mode == "daily":
        return "cron", {"hour": hour, "minute": minute}
    if mode == "weekly":
        # APScheduler 的 day_of_week：0=周一 … 6=周日
        return "cron", {"day_of_week": int(schedule["weekday"]) - 1, "hour": hour, "minute": minute}
    # monthly
    return "cron", {"day": int(schedule["day"]), "hour": hour, "minute": minute}


# ── 配置读写 ──────────────────────────────────────────────────────────

def load_overrides(db: Session) -> dict[str, dict]:
    """读取所有自定义计划（仅被改过的作业）"""
    prefix = SCHEDULE_KEY_PREFIX
    rows = (
        db.query(SystemConfig)
        .filter(SystemConfig.config_key.like(f"{prefix}%"))
        .all()
    )
    result: dict[str, dict] = {}
    for row in rows:
        job_id = row.config_key[len(prefix):]
        try:
            result[job_id] = normalize(json.loads(row.config_value or "{}"))
        except Exception as exc:
            # 配置损坏时回退默认计划，而不是让这个作业消失
            logger.warning("运维计划配置损坏，已回退默认值 job=%s: %s", job_id, exc)
    return result


def get_effective(db: Session | None, job: dict, overrides: dict | None = None) -> dict:
    """取作业当前生效的计划：自定义优先，否则用注册表默认值"""
    if overrides is None:
        overrides = load_overrides(db) if db is not None else {}
    override = overrides.get(job["id"])
    if override:
        return override
    default = dict(job.get("default_schedule") or {})
    default.setdefault("enabled", True)
    return default


def save(db: Session, job: dict, schedule: dict, operator: str) -> dict:
    """保存一个作业的自定义计划（仅落库，不碰调度器 —— 由调用方负责即时生效）"""
    normalized = normalize(schedule)

    if not normalized["enabled"] and not job.get("allow_disable", True):
        raise ValueError(
            f"「{job['name']}」不允许停用：它是延迟删除机制的执行环节，"
            "停用会让已标记的文件永远不会被处理（时间可以改）"
        )

    key = f"{SCHEDULE_KEY_PREFIX}{job['id']}"
    update_config(
        db, key, json.dumps(normalized, ensure_ascii=False), operator,
        description=f"运维作业执行计划 - {job['name']}",
    )

    # 台账写在本服务内而非路由层：需求要求"所有运维操作都留一年记录"，
    # 放在服务层可保证任何调用入口（页面、脚本、将来的批量配置）都被记录，不会漏。
    from app.services import ops_history_service
    ops_history_service.record(
        db, "ops_schedule_update", source="manual", operator=operator, success=True,
        summary=f"修改执行计划：{job['name']} → {describe(normalized)}",
        detail={"job_id": job["id"], "schedule": normalized},
        job_id=job["id"],
    )
    return normalized


def reset(db: Session, job: dict, operator: str) -> dict:
    """恢复默认计划（删除覆盖配置）"""
    key = f"{SCHEDULE_KEY_PREFIX}{job['id']}"
    row = db.query(SystemConfig).filter(SystemConfig.config_key == key).first()
    existed = row is not None
    if existed:
        db.delete(row)
        db.commit()
    default = dict(job.get("default_schedule") or {})
    default.setdefault("enabled", True)
    if existed:
        from app.services import ops_history_service
        ops_history_service.record(
            db, "ops_schedule_reset", source="manual", operator=operator, success=True,
            summary=f"恢复默认执行计划：{job['name']} → {describe(default)}",
            detail={"job_id": job["id"], "schedule": default},
            job_id=job["id"],
        )
    return default


# ── 即时生效（不重启服务）─────────────────────────────────────────────

def apply_to_scheduler(job: dict, schedule: dict) -> dict:
    """把计划应用到运行中的调度器。

    - 已停用 → 从调度器移除（`get_jobs()` 不再包含它，页面显示「已停用」）
    - 启用 / 改过时间 → 重新注册（`replace_existing=True` 覆盖旧触发器）

    返回 {"applied": bool, "reason": str}；调度器未运行时不报错（下次启动会按配置生效）。
    """
    try:
        from app.services import backup_service, ops_registry

        scheduler = backup_service.scheduler
        if not getattr(scheduler, "running", False):
            return {"applied": False, "reason": "调度器未运行，将在下次启动时生效"}

        if not schedule.get("enabled", True):
            if scheduler.get_job(job["id"]):
                scheduler.remove_job(job["id"])
            return {"applied": True, "reason": "已停用，已从调度器移除"}

        kind, kwargs = build_trigger_kwargs(schedule)
        func = ops_registry.resolve_callable(job)
        scheduler.add_job(func, kind, id=job["id"], replace_existing=True, **kwargs)
        return {"applied": True, "reason": "已即时生效"}
    except Exception as exc:
        logger.warning("应用运维计划失败 job=%s: %s", job.get("id"), exc, exc_info=True)
        return {"applied": False, "reason": f"应用失败：{exc}"}