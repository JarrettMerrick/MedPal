# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""
串行任务队列模块

业务背景：
    备份（create_backup）和导出打包（_build_package_background）都是耗时操作，
    会长时间占用数据库连接或文件 I/O 资源。在 SQLite 单写锁模型下，同时运行多个此类
    操作可能导致其他正常读写请求排队超时。
    
    本模块提供一个全局串行锁，确保同一时间只有一个重量级后台任务在执行，
    其余任务排队等待。适用于 < 50 并发用户的中小型系统。

使用方式：
    from app.services.task_queue import run_serial
    run_serial(some_heavy_function, arg1, arg2)
"""

import logging
import threading

logger = logging.getLogger("task_queue")

# 全局串行锁 — 确保同一时间只有一个重量级操作在执行。
#
# [修复 2026-10-22] 必须是 RLock（可重入）而不是 Lock：
#   自动运维「立即执行」备份的调用链是
#       ops_registry.run_job(serial=True)
#         → run_serial(scheduled_backup)      ← 第 1 次加锁
#           → create_backup()
#             → run_serial(_do_create_backup)   ← 同一线程第 2 次加锁
#   用普通 Lock 时第二次 acquire 会永久阻塞（自我死锁），表现为页面点「执行备份」
#   一直转圈、日志只有「开始执行定时备份任务...」没有完成记录，随后再次点击返回
#   「正在执行中」。RLock 允许同一线程重入，嵌套守卫不再互锁。
_heavy_lock = threading.RLock()

# [新增 2026-10-21] 等待串行锁的上限。
#
# 背景（线上问题）：原实现 `with _heavy_lock:` 是**无限等待**。一旦某个重量级任务
# （备份 / 导出打包 / 批量重置）异常卡死并一直占着锁，后续任务会永久排队 ——
# 前端表现为「正在执行中，请勿重复触发」，只能重启进程才能恢复。
#
# 取值 300s：备份、导出正常都在秒级到十几秒；给足冷启动/大导出余量，
# 超过说明确有任务卡住，此时快速失败比无限挂起更安全。
LOCK_TIMEOUT_SECONDS = 300


class SerialTaskTimeout(RuntimeError):
    """等待串行锁超时（说明有其它重量级任务卡住）。"""


def run_serial(task_func, *args, **kwargs):
    """在串行锁保护下执行任务，防止多个重量级操作并发。

    Args:
        task_func: 要执行的可调用对象
        *args: 传递给 task_func 的位置参数
        **kwargs: 传递给 task_func 的关键字参数

    Returns:
        task_func 的返回值

    Raises:
        SerialTaskTimeout: 等待串行锁超过 LOCK_TIMEOUT_SECONDS 秒
    """
    task_name = getattr(task_func, "__name__", str(task_func))
    # [修正 2026-09-19] 三条流程日志由 INFO 降为 DEBUG：它们只表达「排队/开始/结束」，
    # 不含业务参数，对故障定位无帮助；而每次备份、导出、批量重置都会刷三条，
    # 属规范所指的「无意义 INFO 噪声」。
    # 失败记录保留 ERROR 且带堆栈 —— 这里是任务的最终失败点，异常随后向上抛出，
    # 调用方不应重复记录（避免同一次失败产生多条告警）。
    logger.debug("⏳ 排队等待串行锁: %s", task_name)
    if not _heavy_lock.acquire(timeout=LOCK_TIMEOUT_SECONDS):
        logger.error(
            "串行锁等待超时（%ss），放弃执行: %s（可能有任务卡死）",
            LOCK_TIMEOUT_SECONDS, task_name,
        )
        raise SerialTaskTimeout(
            f"等待串行任务锁超时（{LOCK_TIMEOUT_SECONDS} 秒）：可能有其它备份/导出任务卡住，"
            "请稍后重试；若持续出现请联系管理员重启服务"
        )

    logger.debug("▶ 开始执行串行任务: %s", task_name)
    try:
        return task_func(*args, **kwargs)
    except Exception:
        logger.error("串行任务失败: %s", task_name, exc_info=True)
        raise
    finally:
        _heavy_lock.release()
        logger.debug("✓ 串行任务完成: %s", task_name)
