# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""定时备份服务"""
import logging
import os
import re
import shutil
from datetime import datetime, timezone, timedelta
from pathlib import Path

from apscheduler.schedulers.background import BackgroundScheduler
from sqlalchemy import create_engine, text

from app.config import settings, DATA_ROOT
# [新增 2026-09-22] 恢复备份后对齐库结构（备份可能来自旧版本，缺表/缺列）
from app.services.schema_sync import sync_schema

logger = logging.getLogger("backup_service")

# 北京时区（UTC+8）：用于备份文件时间展示
BEIJING_TZ = timezone(timedelta(hours=8))

# 备份目录 - 统一存放在数据根目录下的 data/backups（与 backend 完全隔离）
BACKUP_DIR = DATA_ROOT / "backups"

# [改进] 备份保留策略改为「按天保留」而非固定大数量，防止数据库增长后
# 100 个完整副本占满磁盘。每日凌晨备份一次，保留 N 个 = 最近 N 天。
# [修复] 保留数量改为读取 config.py 的 backup_max_count（由 .env 的
# BACKUP_MAX_COUNT 环境变量覆盖），原先硬编码 7 导致运维配置不生效，
# 与 README 承诺「可通过 .env 调整」不符。
BACKUP_RETENTION_DAYS = settings.backup_max_count
MAX_BACKUPS = BACKUP_RETENTION_DAYS  # 兼容既有引用：每日 1 个，保留最近 N 天

# [改进] 预恢复备份（prerestore_*.db）保留天数：作为恢复失败时的回滚点，
# 超时自动清理，避免每次 restore 累积完整数据库副本永不释放。
PRERESTORE_RETENTION_DAYS = 7

# [改进] 孤儿分片保留时长（小时）：上传会话 init 后未完成/未取消的分片目录，
# 超时清理，避免前端关页/断网导致 _chunks 目录永久残留占用磁盘。
ORPHAN_CHUNK_RETENTION_HOURS = 24

def utc_now():
    """获取当前 UTC 时间（naive），与 app.utils.utc_now() 保持一致"""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _bj_fmt(dt=None, fmt="%Y%m%d_%H%M%S"):
    """格式化时间为北京时间字符串（用于备份文件名等）。

    [修复 2026-10-16] 原实现默认取 utc_now() 后直接格式化，产出的是 UTC
    时间戳，与项目「统一北京时间」口径不符（如文件名中的 063453 实为
    北京时间 14:34），也与已按北京时间命名的 upload_*.db（见 data_io.py
    Q-9 修复）不一致。现默认取当前北京时间（UTC+8）后再格式化。
    """
    if dt is None:
        dt = datetime.now(BEIJING_TZ).replace(tzinfo=None)
    return dt.strftime(fmt)


def _ensure_backup_dir():
    BACKUP_DIR.mkdir(parents=True, exist_ok=True)


# [改进/IO2] 备份文件名白名单：仅允许字母/数字/下划线/连字符/点，且必须以 .db 结尾。
# 备份文件名由系统生成（backup_YYYYmmdd_HHMMSS.db / prerestore_*.db），无需其它字符。
_SAFE_BACKUP_NAME = re.compile(r"^[A-Za-z0-9_\-.]+\.db$")


def _resolve_backup_path(filename: str) -> Path:
    """校验并解析备份文件的绝对路径，防止路径穿越（IO2）。

    校验规则：
      1. 文件名必须匹配白名单（禁止 '/'、'\\'、'..' 等穿越字符）；
      2. 解析后的绝对路径必须仍位于 BACKUP_DIR 目录之内。
    任一不满足则抛 ValueError，由调用方转为错误响应。
    """
    if not filename or not _SAFE_BACKUP_NAME.match(filename):
        raise ValueError("非法的备份文件名")
    _ensure_backup_dir()
    base = BACKUP_DIR.resolve()
    target = (base / filename).resolve()
    # 断言目标路径仍在备份目录内（Windows/Linux 均适用）
    if base != target.parent:
        raise ValueError("非法的备份文件路径")
    return target


def _remove_db_file(path: Path, *, missing_ok: bool = False) -> None:
    """删除 SQLite 数据库文件，并同步清理其 WAL 模式附属文件（-shm / -wal）。

    [新增 2026-10-16] 修复「删除备份遗留 -shm/-wal 附属文件」：
    SQLite 处于 WAL 模式时，.db 文件会伴随 -shm（共享内存索引）与 -wal
    （预写日志）两个附属文件。备份库会保留源库的 WAL 模式标记，且完整性
    校验、恢复流程都会打开备份库，因此 backups 目录中随时可能出现这两个
    附属文件。此前各删除路径只 unlink .db，附属文件随即成为孤儿垃圾残留
    在目录中 —— 既占用磁盘，又干扰人工排查（看起来像"删不干净"）。

    附属文件删除失败（如 Windows 下被进程短暂占用报 WinError 32）只记
    WARNING，不影响主文件删除结果；主文件删除失败的异常仍按原语义上抛。

    Args:
        path: 数据库文件路径（如 BACKUP_DIR / "backup_xxx.db"）。
        missing_ok: 主文件不存在时是否忽略异常（与 Path.unlink 语义一致）。
    """
    path.unlink(missing_ok=missing_ok)
    for suffix in ("-shm", "-wal"):
        sidecar = path.with_name(path.name + suffix)
        try:
            sidecar.unlink(missing_ok=True)
        except OSError as e:
            logger.warning(
                "删除数据库附属文件失败（已忽略，不影响主流程）: %s: %s",
                sidecar.name, e,
            )


def _get_db_path() -> Path:
    db_path = settings.database_url.replace("sqlite:///", "")
    return Path(db_path)


def _restore_baseline_data() -> None:
    """恢复备份后补齐基础业务数据（角色权限、系统配置）。幂等，可重复调用。

    [新增 2026-09-22] 与 sync_schema 的关系：前者对齐**结构**（建表/补列），
    本函数补齐**数据**（权限点、role_id 关联、配置项）。二者缺一不可 ——
    只对齐结构时，恢复旧备份后会出现「登录成功但到处提示缺少权限」：
    权限表里只有当年的权限点，且旧数据的 users.role_id 为空。

    每一步都用独立 try 包裹，任一步失败只记 WARNING，不影响其余步骤，
    也绝不因此让一次已经成功的恢复被回滚。
    """
    from app.database import SessionLocal

    # ① 角色 / 权限点 / role_id 回填
    try:
        from app.services.role_initializer import init_default_roles

        db = SessionLocal()
        try:
            init_default_roles(db)
            db.commit()
            logger.info("恢复后处理：角色与权限初始化完成")
        finally:
            db.close()
    except Exception as e:
        logger.warning("恢复后处理：角色与权限初始化失败（非致命）: %s", e, exc_info=True)

    # ② 系统配置（口令模板、功能开关等默认值）
    try:
        from app.services.system_config_service import init_default_configs

        db = SessionLocal()
        try:
            init_default_configs(db)
            db.commit()
            logger.info("恢复后处理：系统配置初始化完成")
        finally:
            db.close()
    except Exception as e:
        logger.warning("恢复后处理：系统配置初始化失败（非致命）: %s", e, exc_info=True)


def _verify_sqlite_integrity(path: Path) -> tuple[bool, str]:
    """校验 SQLite 文件的物理与逻辑完整性。返回 (是否通过, 说明文本)。

    [新增 2026-09-21 / 存储审计 D-2、D-3] 备份体系此前**从不校验完整性**：
    备份可能因磁盘坏道、写入中断、传输损坏而产生一个"存在但已损坏"的文件，
    而要等到真正恢复时才发现 —— 那时通常已经没有别的可用备份了。

    这是备份体系最危险的失效模式：**静默失效**（文件在、看起来正常、实际不可用）。
    因此校验必须前置到「生成时」与「恢复前」两个节点：

      - 生成时校验（D-3）：及时发现损坏，当场重试或告警，不至于让当天没有可用备份；
      - 恢复前校验（D-2）：避免把一个损坏的备份写进正在使用的数据库。

    实现要点：
      - 以**只读 URI** 打开（`mode=ro`），确保校验动作本身不会修改文件
        （SQLite 在普通连接下可能触发 WAL 恢复等写操作）；
      - `PRAGMA integrity_check` 全表扫描校验 B 树结构与索引一致性，
        正常返回单行 "ok"，异常时返回具体的损坏描述；
      - 该校验是**全库扫描**，对大库有一定耗时，因此只在上述两个关键节点调用。
    """
    import sqlite3

    if not path.exists():
        return False, "文件不存在"
    if path.stat().st_size == 0:
        return False, "文件大小为 0"

    try:
        conn = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True, timeout=30)
        try:
            row = conn.execute("PRAGMA integrity_check").fetchone()
            result = (row[0] if row else "") or "unknown"
        finally:
            conn.close()
    except Exception as e:
        return False, f"校验异常: {type(e).__name__}: {e}"

    if result.lower() == "ok":
        return True, "ok"
    # 损坏时 integrity_check 会给出多行描述，取首行即可（完整内容过长且无助于决策）
    return False, result.splitlines()[0] if result else "未知损坏"


def create_backup() -> dict:
    """执行一次备份，返回备份信息。
    
    [改进] 通过串行锁保护，防止与导出打包等重量级操作并发执行。"""
    from app.services.task_queue import run_serial
    return run_serial(_do_create_backup)


def _do_create_backup() -> dict:
    """实际执行备份的内部函数（由 run_serial 调度）"""
    import sqlite3
    _ensure_backup_dir()
    db_path = _get_db_path()
    if not db_path.exists():
        logger.error(f"数据库文件不存在: {db_path}")
        return {"success": False, "error": "数据库文件不存在"}

    timestamp = _bj_fmt()
    filename = f"backup_{timestamp}.db"
    backup_path = BACKUP_DIR / filename

    try:
        # [改造 2026-09-21 / 存储审计 D-3] 备份 + 完整性校验，最多尝试 2 次。
        #
        # 原实现只做 backup 就宣告成功，从不校验 —— 磁盘坏道、写入中断、文件系统
        # 异常都可能产出一个"存在但已损坏"的备份文件，而**要等到真正恢复时才会发现**。
        # 那时通常已没有别的可用备份，等于备份体系静默失效。
        #
        # 现改为：每次备份后立即 integrity_check；不通过则删除该文件并重试一次。
        # 两次都失败说明不是偶发问题，记 ERROR + 通知管理员（而不是悄悄返回失败）。
        verified = False
        verify_detail = ""
        for attempt in (1, 2):
            source_conn = sqlite3.connect(str(db_path))
            dest_conn = sqlite3.connect(str(backup_path))
            try:
                # 使用SQLite的.backup命令进行安全备份，确保数据一致性
                source_conn.backup(dest_conn)
            finally:
                dest_conn.close()
                source_conn.close()

            verified, verify_detail = _verify_sqlite_integrity(backup_path)
            if verified:
                logger.info(f"使用SQLite backup命令完成备份并通过完整性校验: {filename}")
                break

            logger.warning(
                f"备份完整性校验未通过（第 {attempt}/2 次）: {filename}, 原因: {verify_detail}"
            )
            try:
                # 不留损坏的备份，避免被误认为可用；同时清理 WAL 附属文件
                _remove_db_file(backup_path, missing_ok=True)
            except OSError as rm_err:
                logger.warning(f"删除损坏备份失败: {rm_err}", exc_info=True)

        if not verified:
            # 两次均失败 → 这不是偶发问题，必须让管理员知道「今天没有可用备份」
            logger.error(
                f"[CRITICAL] 备份完整性校验连续 2 次失败，本次备份未生成: {filename}, "
                f"原因: {verify_detail}"
            )
            try:
                _notify_system_admins(
                    "数据库备份失败",
                    f"本次备份连续 2 次未通过完整性校验（{verify_detail}），"
                    "当前没有生成可用备份，请尽快检查磁盘与文件系统状态。",
                    "critical",
                )
            except Exception as notify_err:
                logger.warning(f"备份失败告警通知未发出: {notify_err}", exc_info=True)
            return {"success": False, "error": f"备份完整性校验失败: {verify_detail}"}

        size = backup_path.stat().st_size

        # [修复] 清理旧备份：按日期去重，保留最近 N 天每天 1 份（每日保留最新一份）。
        # 原先按文件名排序取前 N 个（backup_YYYYmmdd_HHMMSS.db），同日多次备份
        # （定时+手动）会挤占天数窗口，导致实际保留天数不足 N 天。
        all_backups = sorted(BACKUP_DIR.glob("backup_*.db"), reverse=True)
        seen_dates: set[str] = set()
        to_delete: list[Path] = []
        for b in all_backups:
            m = re.match(r"^backup_(\d{8})_\d{6}\.db$", b.name)
            if not m:
                continue  # 非标准命名（prerestore_/upload_ 等）不参与去重
            date = m.group(1)
            if date not in seen_dates and len(seen_dates) < MAX_BACKUPS:
                seen_dates.add(date)  # 保留该日最新一份
            else:
                to_delete.append(b)  # 同日旧份 或 超出天数窗口的旧备份
        for old in to_delete:
            _remove_db_file(old)  # [修复 2026-10-16] 同步清理 -shm/-wal 附属文件
            # [修正 2026-09-19] 循环内逐条 INFO → DEBUG：符合「禁止在循环中打 INFO」，
            # 数量已在下方汇总日志中体现，逐条输出只会稀释有用信息。
            logger.debug(f"已清理旧备份: {old.name}")

        # [改进] 清理过期的预恢复备份，避免每次恢复累积完整副本
        _clean_prerestore_backups()
        # [修复 2026-12-09] 同步清理过期的「上传备份恢复」副本（upload_*.db）：
        # 原先这类副本既不进备份列表、也不参与任何保留策略，会无限累积占满磁盘。
        _clean_upload_backups()
        # [新增 2026-10-16] 兜底清扫历史遗留 / 删除失败的孤儿 -shm/-wal 附属文件
        _clean_orphan_sidecars()

        logger.info(f"备份成功: {filename}, 大小: {size} bytes")
        return {
            "success": True,
            "filename": filename,
            "size": size,
            "created_at": timestamp,
        }
    except Exception as e:
        logger.error(f"备份失败: {e}", exc_info=True)
        return {"success": False, "error": str(e)}


def _clean_prerestore_backups():
    """[改进] 清理超过保留天数的预恢复备份文件（prerestore_*.db）。

    每次 restore_backup 都会生成一份完整数据库副本作为回滚点，若不清
    理，管理员多次恢复会无限累积、占满磁盘。此处按 mtime 超时删除。"""
    try:
        cutoff = utc_now().timestamp() - PRERESTORE_RETENTION_DAYS * 86400
        for f in BACKUP_DIR.glob("prerestore_*.db"):
            try:
                if f.stat().st_mtime < cutoff:
                    _remove_db_file(f)  # [修复 2026-10-16] 同步清理 -shm/-wal 附属文件
                    logger.debug(f"已清理过期预恢复备份: {f.name}")  # [修正 2026-09-19] 循环内 INFO → DEBUG
            except OSError as rm_err:
                # [修正 2026-09-19] 原为静默 pass：单个备份文件删除失败虽不影响整体，
                # 但完全不留痕会让残留文件无从解释，故降级为 warning 留痕。
                logger.warning(
                    "删除过期预恢复备份失败（已忽略，不影响主流程）: %s", f,
                    exc_info=True,
                )
    except Exception as e:
        logger.warning(f"清理预恢复备份失败（非致命）: {e}", exc_info=True)


def _clean_upload_backups():
    """[修复 2026-12-09] 清理超过保留天数的「上传备份恢复」副本（upload_*.db）。

    从本地上传备份恢复时会把上传的文件原样留在 backups/（前缀 upload_），
    它不参与 backup_ 的按天去重，原先也没有任何清理入口 —— 每次恢复都留一份
    完整数据库副本，管理员在界面上既看不到也删不掉。此处按与 prerestore 相同的
    保留天数（PRERESTORE_RETENTION_DAYS）按 mtime 清理。"""
    try:
        cutoff = utc_now().timestamp() - PRERESTORE_RETENTION_DAYS * 86400
        for f in BACKUP_DIR.glob("upload_*.db"):
            try:
                if f.stat().st_mtime < cutoff:
                    _remove_db_file(f)
                    logger.debug(f"已清理过期上传备份副本: {f.name}")
            except OSError as rm_err:
                logger.warning(
                    "删除过期上传备份副本失败（已忽略，不影响主流程）: %s", f,
                    exc_info=True,
                )
    except Exception as e:
        logger.warning(f"清理上传备份副本失败（非致命）: {e}", exc_info=True)


def _clean_orphan_sidecars():
    """清扫备份目录中无主库的孤儿附属文件（*-shm / *-wal）。

    [新增 2026-10-16] 「删除备份遗留 -shm/-wal 附属文件」问题的兜底：
    历史版本删除 .db 时未清理附属文件，或附属文件删除时被进程短暂占用
    （Windows WinError 32）而失败，都会让孤儿 -shm/-wal 残留在目录中。
    附属文件脱离同名 .db 后毫无意义（SQLite 只会随主库打开读取它），
    属纯垃圾文件。此处随每次创建备份顺带清扫，防止残留持续累积。

    安全约束：只删除「同名 .db 已不存在」的附属文件，绝不触碰仍有主库
    引用的文件；任何失败只记日志（WARNING/DEBUG），不影响备份主流程。
    """
    try:
        for suffix in ("-shm", "-wal"):
            for f in BACKUP_DIR.glob(f"*{suffix}"):
                try:
                    db_path = f.with_name(f.name[: -len(suffix)])
                    if db_path.exists():
                        continue  # 主库仍在，附属文件仍有意义
                    f.unlink(missing_ok=True)
                    logger.debug(f"已清理孤儿附属文件: {f.name}")
                except OSError as e:
                    logger.warning(
                        "清理孤儿附属文件失败（已忽略，不影响主流程）: %s: %s",
                        f.name, e,
                    )
    except Exception as e:
        logger.warning(f"清理孤儿附属文件失败（非致命）: {e}", exc_info=True)


def clean_orphan_chunks():
    """[改进] 清理上传会话超时未完成的孤儿分片目录（data/uploads/_chunks/{upload_id}）。

    分片上传在 init 后，若前端未调用 complete 也未调用 cancel（刷新、断网、
    关闭页面），对应 _chunks 目录会永久残留，需定时清理释放磁盘。"""
    try:
        from app.database import SessionLocal
        from app.models.upload_session import UploadSession
        from app.services.upload_service import UPLOAD_ROOT

        chunk_root = Path(UPLOAD_ROOT) / "_chunks"
        if not chunk_root.is_dir():
            return

        db = SessionLocal()
        try:
            # 取出所有 active 会话及其最后更新时间，用于判定孤儿
            active = db.query(UploadSession).filter(
                UploadSession.status == "active"
            ).all()
            active_map = {s.upload_id: s.updated_at for s in active}
        finally:
            db.close()

        # 统一用 UTC 时间戳比较，避免时区歧义（updated_at 存的是 UTC）
        now_ts = datetime.now(timezone.utc).timestamp()
        cutoff_ts = now_ts - ORPHAN_CHUNK_RETENTION_HOURS * 3600
        # [新增 2026-10-16] 统计删除数量，供自动运维页手动执行时展示结果
        deleted = 0
        for d in chunk_root.iterdir():
            if not d.is_dir():
                continue
            upload_id = d.name
            sess = active_map.get(upload_id)
            # 会话已不存在，或最后更新超过保留时长 → 判定为孤儿，清理
            is_orphan = True
            if sess is not None:
                try:
                    sess_ts = sess.replace(tzinfo=timezone.utc).timestamp()
                    if sess_ts > cutoff_ts:
                        is_orphan = False
                except Exception:
                    is_orphan = True
            if is_orphan:
                try:
                    shutil.rmtree(d, ignore_errors=True)
                    deleted += 1
                    logger.debug(f"已清理孤儿分片目录: {upload_id}")  # [修正 2026-09-19] 循环内 INFO → DEBUG
                except Exception:
                    # [修复 2026-09-19] 原为静默 pass：异常被完全吞掉会让问题无从定位。
                    # 此处保持「旁路失败不影响主流程」的语义不变，但降级为 warning 并带堆栈留痕。
                    logger.warning(
                        "旁路操作失败（已忽略，不影响主流程）", exc_info=True
                    )
        # [新增 2026-10-16] 返回清理数量，供自动运维页手动执行时展示结果
        return {"chunks": deleted}
    except Exception as e:
        # [修正 2026-09-19] 等级由 ERROR 降为 WARN：属每日定时清理任务，
        # 失败多为文件占用一类可预知情况，次日会重跑；打 ERROR 会持续刷新告警、
        # 淹没真正的严重问题（ERROR 在配置了告警的系统中会触发通知甚至电话）。
        logger.warning(f"清理孤儿分片失败: {e}", exc_info=True)


# [下线 2026-10-16] 原 clean_orphan_images()（每日 03:15 无人参与地物理删除孤儿图片）
# 已按需求「彻底取消所有未经用户确认的自动清理」整体移除。
# 新的处理入口在 services/orphan_cleanup_service.py：
#     扫描（只读）→ 人工审阅 → 标记 → 延迟 7 天 → 移入回收站 → 期满物理删除
# 物理删除的唯一入口是 orphan_cleanup_service.purge_due_trash()，且只处理
# "已被人工确认过、且回收站已到期"的文件。


def delete_backup(filename: str) -> dict:
    """删除指定备份文件"""
    _ensure_backup_dir()
    # [改进/IO2] 净化文件名，防止 ?filename=../../ 路径穿越删除任意文件
    try:
        backup_path = _resolve_backup_path(filename)
    except ValueError as e:
        return {"success": False, "error": str(e)}
    if not backup_path.exists():
        return {"success": False, "error": "备份文件不存在"}
    if not backup_path.is_file():
        return {"success": False, "error": "路径不是文件"}
    try:
        # [修复 2026-10-16] 同步清理 -shm/-wal 附属文件，避免目录残留垃圾
        _remove_db_file(backup_path)
        logger.info(f"已删除备份文件: {filename}")
        return {"success": True, "message": f"已删除备份文件: {filename}"}
    except Exception as e:
        logger.error(f"删除备份文件失败: {e}", exc_info=True)
        return {"success": False, "error": str(e)}


def get_backup_list() -> list[dict]:
    """获取备份文件列表

    [修复 2026-12-09] 除自动备份（backup_*.db）外，一并列出「上传备份恢复」留下的
    upload_*.db 副本 —— 原先这类副本对管理员不可见，既无法确认存在也无法删除。
    自动备份的排序与字段保持不变，upload_ 条目按文件名倒序追加在后面。
    """
    _ensure_backup_dir()
    backups = []
    files = (
        sorted(BACKUP_DIR.glob("backup_*.db"), reverse=True)
        + sorted(BACKUP_DIR.glob("upload_*.db"), reverse=True)
    )
    for f in files:
        stat = f.stat()
        # 从文件名解析时间
        name = f.name
        ts = name.replace("backup_", "").replace("upload_", "").replace(".db", "")
        backups.append({
            "filename": name,
            "size": stat.st_size,
            "created_at": ts,
            "modified_at": datetime.fromtimestamp(stat.st_mtime, tz=BEIJING_TZ).strftime("%Y-%m-%d %H:%M:%S"),
        })
    return backups


def restore_backup(filename: str, operator: str | None = None) -> dict:
    """从备份文件恢复数据库。

    [修复] 通过串行任务队列执行：备份任务（create_backup/_do_create_backup）会用
    sqlite3 连接长时间持有 medical.db，若恢复与其并发，Windows 下删除文件会持续
    报 WinError 32（dispose/重试都无法释放其他任务的连接）。与备份/打包共用串行锁，
    保证同一时间只有一个重量级数据库操作。

    Args:
        operator: 发起恢复的操作者工号，用于恢复成功后的审计留痕（问题10a）。
    """
    from app.services.task_queue import run_serial
    return run_serial(_restore_backup_impl, filename, operator)


def _restore_backup_impl(filename: str, operator: str | None = None) -> dict:
    """restore_backup 的实际实现（在串行锁保护下执行）"""
    # [改进/IO2] 净化文件名，防止路径穿越恢复非备份目录内的任意文件
    try:
        backup_path = _resolve_backup_path(filename)
    except ValueError as e:
        return {"success": False, "error": str(e)}
    if not backup_path.exists():
        return {"success": False, "error": "备份文件不存在"}

    # ── [新增 2026-09-21 / 存储审计 D-2] 恢复前校验备份完整性 ──
    # 这是恢复流程中**最关键的一道闸门**。
    #
    # 原实现直接把这个文件的内容写进正在使用的 medical.db。若备份本身损坏
    # （磁盘坏道、当初备份时写入中断、跨机传输损坏），写入会中途失败，
    # 而此时**生产库已被写入一半** —— 结果从「备份不可用」恶化为「生产数据也损坏」，
    # 且必须人工介入才能恢复。
    #
    # 因此：先校验，不通过就**在动生产库之前**中止。此时生产库完好无损，
    # 用户只需换一个备份文件重试即可，不产生任何次生损害。
    _ok, _detail = _verify_sqlite_integrity(backup_path)
    if not _ok:
        logger.error(
            f"备份文件完整性校验失败，已中止恢复（生产库未做任何改动）: "
            f"{filename}, 原因: {_detail}"
        )
        try:
            _notify_system_admins(
                "数据库恢复已中止",
                f"备份文件 {filename} 未通过完整性校验（{_detail}），"
                "恢复流程已在写入前中止，现有数据未受影响。请改用其他备份文件。",
                "critical",
            )
        except Exception as notify_err:
            logger.warning(f"恢复中止告警未发出: {notify_err}", exc_info=True)
        return {"success": False, "error": f"备份文件已损坏，恢复已中止: {_detail}"}

    db_path = _get_db_path()
    # [新增] 记录预恢复副本路径，供失败时自动回滚使用（原实现仅保留副本待人工处理）
    _pre_restore_path: Path | None = None
    try:
        import sqlite3

        # 先备份当前数据库（预防性）
        timestamp = _bj_fmt()
        pre_restore = BACKUP_DIR / f"prerestore_{timestamp}.db"
        _pre_restore_path = pre_restore  # [新增] 供外层失败分支自动回滚使用
        if db_path.exists():
            try:
                src_conn = sqlite3.connect(str(db_path))
                dst_conn = sqlite3.connect(str(pre_restore))
                src_conn.backup(dst_conn)
                dst_conn.close()
                src_conn.close()
                logger.info(f"已创建预恢复备份: {pre_restore.name}")
            except Exception as pre_err:
                logger.warning(f"创建预恢复备份失败（非致命）: {pre_err}", exc_info=True)

        # 1. 释放现有数据库连接
        import app.database as db_module
        try:
            db_module.engine.dispose()
        except Exception:
            # [修复 2026-09-19] 原为静默 pass：异常被完全吞掉会让问题无从定位。
            # 此处保持「旁路失败不影响主流程」的语义不变，但降级为 warning 并带堆栈留痕。
            logger.warning(
                "旁路操作失败（已忽略，不影响主流程）", exc_info=True
            )

        # 2. [修复] 直接从备份恢复到 db_path，不再"删除旧文件 + 重命名"。
        #    Windows 下 medical.db 常被 SQLAlchemy 连接池或并发请求持续占用，
        #    unlink 会报 WinError 32（即使 engine.dispose() + 重试也无法保证释放）；
        #    改用 SQLite backup API 直接写入目标文件，由 SQLite 内部协调文件锁，
        #    跨平台可靠（backup 会自动重试等待 busy 目标释放）。
        #
        #    先执行 WAL checkpoint(TRUNCATE) 把可能残留的 WAL 合并进主文件，
        #    避免 backup 写入后新连接读到旧的 WAL 数据。
        try:
            _chk = sqlite3.connect(str(db_path), timeout=30)
            try:
                _chk.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            finally:
                _chk.close()
        except Exception as chk_err:
            logger.warning(f"恢复前 WAL checkpoint 失败（非致命）: {chk_err}", exc_info=True)

        try:
            src_conn = sqlite3.connect(str(backup_path))
            try:
                # timeout=30 提供锁等待超时；backup 遇 busy 目标会自动重试等待
                dst_conn = sqlite3.connect(str(db_path), timeout=30)
                try:
                    src_conn.backup(dst_conn)
                finally:
                    dst_conn.close()
            finally:
                src_conn.close()
            logger.info(f"已从备份文件直接恢复数据库: {backup_path.name}")

            # ── [新增 2026-09-21 / 存储审计 D-2] 恢复后校验目标库 ──
            # 恢复前已校验源备份，此处再校验**写入结果**：SQLite backup API 在
            # 目标磁盘空间不足、文件系统异常等情况下，可能出现"调用成功但写入不完整"。
            # 此时必须立即发现并回滚，否则应用会带着一个损坏的库继续对外服务。
            _dst_ok, _dst_detail = _verify_sqlite_integrity(db_path)
            if not _dst_ok:
                raise RuntimeError(f"恢复后目标库完整性校验未通过: {_dst_detail}")
            logger.info("恢复后目标库完整性校验通过")
        except Exception as restore_err:
            # [修正 2026-09-19] ERROR → DEBUG：该异常会被向上抛出，由本函数外层
            # 统一以 ERROR + 堆栈记录（见下方 except）。此处再记 ERROR 属「重复记录
            # 同一事件」，会让一次失败产生两条告警，故降为 DEBUG 仅保留过程痕迹。
            logger.debug(f"数据库恢复写入失败，交由外层统一记录: {restore_err}")
            raise restore_err

        # 3. [修复/问题10b] 不再热替换全局 engine / SessionLocal。
        #    原实现在 dispose 后重建 engine 并重新绑定 SessionLocal，
        #    导致在途请求已 check out 的 Session 仍绑定旧引擎，
        #    其下一次 IO 会因旧引擎已被 dispose 而失败（500）。
        #    改为复用同一个 engine：dispose() 关闭池内连接后，
        #    后续新请求从该 engine 取到的即是读取恢复后数据的全新连接；
        #    已 checkout 的连接在归还时才关闭，不影响正在处理的请求。
        try:
            db_module.engine.dispose()
        except Exception as dispose_err:
            logger.warning(f"恢复后释放数据库连接失败（非致命）: {dispose_err}", exc_info=True)

        # 4. [修复/问题10a] 「恢复」审计留痕必须写在**恢复后的新库**上。
        #    [安全 2026-12-09] 写入时机进一步后移：原位置在 sync_schema() 与
        #    engine.dispose() 之前，恢复旧版本备份（缺 system_logs 等新表）时
        #    必然失败（`no such table: system_logs` → PendingRollbackError），
        #    审计链上缺「谁在何时恢复过数据」这一条。详见本函数末尾的写入点。

        # ── [新增 2026-09-22] 恢复后把库结构对齐到当前版本 ──
        #
        # 起因是一次真实故障：恢复了一份旧版本备份（只有 24 张表，当前需要 50 张），
        # 而建表与自动补列**只在应用启动时执行** —— 恢复后未重启，登录时查询
        # `rate_limit_records` 直接 `no such table`，表现为「500 服务器内部错误、
        # 应用无法登录」，但数据其实完好无损，纯粹是结构没对齐。
        #
        # 这里主动对齐，使恢复流程**自洽**：无论备份来自哪个版本，
        # 恢复完成即是可用状态，不必依赖使用者"记得重启应用"。
        # sync_schema 是纯增量操作（只建缺失的表、只加缺失的列），幂等且不动存量数据；
        # 它内部所有异常都被吞掉并记日志，绝不会因为补列失败而让一次成功的恢复回滚。
        schema_stats = sync_schema()
        if schema_stats.get("tables_created") or schema_stats.get("columns_added"):
            logger.warning(
                f"恢复的备份来自较旧版本，已自动对齐库结构: "
                f"新建表 {len(schema_stats.get('tables_created', []))} 张, "
                f"补列 {len(schema_stats.get('columns_added', []))} 个"
                + (
                    f"; 有 {len(schema_stats.get('columns_skipped', []))} 列需人工处理"
                    if schema_stats.get("columns_skipped") else ""
                )
            )

        # ── [新增 2026-09-22] 释放连接池，让后续连接能看到刚新建的表 ──
        #
        # 为什么要单独做这一步：SQLite 会**缓存 schema**。恢复流程中
        # sync_schema() 新建的表（如 system_logs），对**恢复之前就已打开**的连接
        # 是不可见的 —— 那些连接手里仍是旧 schema，查询新表会报
        # `no such table: system_logs`，进而导致事务回滚、连带抛出
        # PendingRollbackError。
        #
        # 历史实测表现（修复前）：恢复本身成功，但当时紧随其后的「恢复审计留痕」
        # 必然失败（no such table: system_logs → PendingRollbackError 组合），
        # 审计链上缺「谁在何时恢复过数据」这一条。
        # [安全 2026-12-09] 现已把审计写入点移到本段 dispose 与基础数据回填之后，
        # 上述失败不再发生；此处 dispose 仍是必需的（让连接池丢弃旧 schema 缓存）。
        #
        # dispose() 会关闭池内所有连接（含残留的旧 schema 连接），
        # 后续新建的连接自然带上最新 schema。
        try:
            import app.database as _db_mod
            _db_mod.engine.dispose()
        except Exception as dispose_err:
            logger.warning("恢复后释放连接池失败（非致命）: %s", dispose_err, exc_info=True)

        # ── [新增 2026-09-22] 恢复后补齐基础业务数据 ──
        #
        # sync_schema 只对齐**结构**，不填充**数据**。恢复旧备份后还会缺：
        #   · permissions 只有当年的权限点 → 新模块的入口/接口全部 403
        #   · users.role_id 为空（旧表没有该列）→ 账号查不到角色，权限判定为空集
        #   · system_configs 缺少新增的配置项 → 相关功能取不到默认值
        # 这三项的初始化原本只在**应用启动**时执行，于是恢复后必须重启才行。
        # 现象「登录后提示缺少权限」与原因「role_id 为空」之间毫无提示关系，
        # 排查成本极高 —— 索性在恢复流程内一并完成。
        #
        # 安全性：这些初始化函数都是**幂等**的（只补充缺失项，不删除、不覆盖已有配置），
        # 且每一步都有独立的 try 包裹（一个失败不影响其余），不会让一次成功的恢复回滚。
        _restore_baseline_data()

        # ── [安全 2026-12-09] 「恢复」审计留痕的最终写入点 ──
        #
        # 必须放在 sync_schema() → engine.dispose() → _restore_baseline_data() 全部完成之后：
        #   · sync_schema 建齐新表（含 system_logs），审计才有表可写；
        #   · dispose 让连接池丢弃缓存了旧 schema 的连接，避免 PendingRollbackError；
        #   · 基础数据回填完成后，审计条目与库状态一致（不会被后续初始化覆盖）。
        # 失败仍按「非致命」处理：恢复本身已成功，不能因留痕失败而回滚数据，
        # 但必须留下 WARNING 以便排查。
        try:
            from app.services.audit_service import record_audit
            sess = db_module.SessionLocal()
            try:
                record_audit(
                    sess, "restore", operator or "system",
                    detail=f"file={filename}, prerestore={pre_restore.name}",
                    target=filename, ip_address=None,
                )
                sess.commit()
            finally:
                sess.close()
        except Exception as audit_err:
            logger.warning(f"恢复审计留痕失败（非致命）: {audit_err}", exc_info=True)

        # 保留预恢复备份文件（prerestore_*.db），作为恢复失败/发现问题时的回滚点
        # [修正 2026-09-19] 原为连续两条「数据库恢复成功」（内容重叠且无信息增量），
        # 合并为一条，同时保留回滚点位置与引擎状态两个关键信息。
        logger.info(
            f"数据库恢复成功: {filename}，引擎已重新初始化，"
            f"预恢复备份保留于 {pre_restore.name}"
        )
        return {"success": True, "message": f"已从 {filename} 恢复数据"}
    except Exception as e:
        logger.error(f"数据库恢复失败: {e}", exc_info=True)

        # ── [新增 2026-09-21 / 存储审计 D-2] 失败自动回滚 ──
        # 原实现在失败时只保留一个 prerestore 副本，**等待人工介入**。
        # 但恢复失败往往发生在数据已被写入一半的状态，应用此时仍在对外服务，
        # 期间所有读写都会作用在这个不一致的库上 —— 拖得越久，损害越难收拾。
        #
        # 现改为：一旦恢复流程抛错，立即用预恢复副本把库还原到操作前的状态。
        # 回滚成功后系统即可正常使用（等于"本次恢复没发生过"），
        # 管理员可从容排查原因、换个备份重试，而不是在故障中抢时间。
        rollback_note = ""
        if _pre_restore_path is not None and _pre_restore_path.exists():
            try:
                import sqlite3 as _sqlite3

                import app.database as db_module_rb

                try:
                    db_module_rb.engine.dispose()
                except Exception:
                    logger.warning("回滚前释放数据库连接失败（继续尝试回滚）", exc_info=True)

                _src = _sqlite3.connect(str(_pre_restore_path))
                _dst = _sqlite3.connect(str(db_path), timeout=30)
                try:
                    _src.backup(_dst)
                finally:
                    _dst.close()
                    _src.close()

                try:
                    db_module_rb.engine.dispose()
                except Exception:
                    logger.warning("回滚后释放数据库连接失败", exc_info=True)

                _rb_ok, _rb_detail = _verify_sqlite_integrity(db_path)
                if _rb_ok:
                    rollback_note = f"，已自动回滚到恢复前状态（{_pre_restore_path.name}）"
                    logger.info(
                        f"恢复失败后已自动回滚到恢复前状态: {_pre_restore_path.name}"
                    )
                else:
                    rollback_note = f"，回滚后校验未通过（{_rb_detail}），需人工介入"
                    logger.error(
                        f"[CRITICAL] 自动回滚后数据库完整性校验仍未通过: {_rb_detail}，"
                        f"请立即人工介入，预恢复副本位于 {_pre_restore_path}"
                    )
            except Exception as rb_err:
                rollback_note = f"，自动回滚失败（{rb_err}），需人工介入"
                logger.error(
                    f"[CRITICAL] 恢复失败后自动回滚也失败: {rb_err}，"
                    f"请立即人工介入，预恢复副本位于 {_pre_restore_path}",
                    exc_info=True,
                )
        else:
            rollback_note = "，且无可用的预恢复副本（恢复前未成功创建），需人工介入"
            logger.error(
                "[CRITICAL] 恢复失败且没有可用的预恢复副本，无法自动回滚，请立即人工介入"
            )

        # 无论自动回滚结果如何都要通知管理员：这是一次严重的失败，必须有人知晓
        try:
            _notify_system_admins(
                "数据库恢复失败",
                f"从 {filename} 恢复失败：{e}{rollback_note}",
                "critical",
            )
        except Exception as notify_err:
            logger.warning(f"恢复失败告警未发出: {notify_err}", exc_info=True)

        return {"success": False, "error": f"{e}{rollback_note}"}


def scheduled_backup():
    """定时备份任务

    [新增 2026-10-16] 返回执行结果：原先返回 None，「系统设置 → 自动运维」页面
    在手动补跑备份时无法反馈"到底成功没有"。返回值同时被自动运维注册表用于
    生成中文结果说明。
    """
    logger.info("开始执行定时备份任务...")
    result = create_backup()
    if result["success"]:
        logger.info(f"定时备份完成: {result['filename']}")
        return {"backup_file": result.get("filename", "")}
    # [修正 2026-09-19] ERROR → WARN：具体失败原因已在 create_backup 内记录，
    # 此处仅作调度层摘要，重复打 ERROR 会让同一次失败触发两条告警。
    logger.warning(f"定时备份失败: {result.get('error')}")
    return {"success": False, "error": result.get("error", "备份失败")}


def clean_expired_packages():
    """清理过期打包文件（保留1天）"""
    try:
        from app.database import SessionLocal
        from app.models.export_package import ExportPackage

        db = SessionLocal()
        try:
            expired = db.query(ExportPackage).filter(
                ExportPackage.expires_at < utc_now().replace(tzinfo=None)
            ).all()
            # 导出目录 - 统一存放在数据根目录下的 data/exports（与 backend 完全隔离）
            exports_dir = DATA_ROOT / "exports"
            for p in expired:
                zip_path = exports_dir / p.filename
                if zip_path.exists():
                    zip_path.unlink()
                db.delete(p)
            if expired:
                db.commit()
                logger.info(f"已清理 {len(expired)} 个过期打包文件")
            # [新增 2026-10-16] 返回清理数量，供自动运维页手动执行时展示结果
            return {"packages": len(expired)}
        finally:
            db.close()
    except Exception as e:
        logger.warning(f"清理过期打包文件失败: {e}", exc_info=True)  # [修正 2026-09-19] ERROR → WARN（定时清理，可重跑）


def clean_expired_blacklist():
    """清理过期的 token 黑名单条目"""
    try:
        from app.database import SessionLocal
        from app.services.auth_service import cleanup_expired_blacklist

        db = SessionLocal()
        try:
            deleted = cleanup_expired_blacklist(db)
            if deleted:
                logger.info(f"已清理 {deleted} 个过期 token 黑名单条目")
            # [新增 2026-10-16] 返回清理数量，供自动运维页手动执行时展示结果
            return {"blacklist": deleted}
        finally:
            db.close()
    except Exception as e:
        logger.warning(f"清理过期 token 黑名单失败: {e}", exc_info=True)  # [修正 2026-09-19] ERROR → WARN（定时清理，可重跑）


# ---- [改进] 新增长期运行维护任务 ----

def checkpoint_wal():
    """定时执行 WAL checkpoint，控制 SQLite -wal 文件大小。
    
    WAL 模式下，写入操作先追加到 -wal 文件，仅在 checkpoint 时合并回主数据库。
    若不主动触发 checkpoint，-wal 文件在高写入负载下会持续增长至数百 MB 甚至 GB。
    使用 TRUNCATE 模式确保 checkpoint 后 -wal 文件被截断释放空间。
    """
    try:
        from app.database import engine
        with engine.connect() as conn:
            conn.execute(text("PRAGMA wal_checkpoint(TRUNCATE)"))
        logger.info("WAL checkpoint 完成")
        return {"ok": True}   # [新增 2026-10-16] 供自动运维页展示执行结果
    except Exception as e:
        logger.warning(f"WAL checkpoint 失败（非致命）: {e}", exc_info=True)
        return {"ok": False}


# [改进/1.0.9] WAL 文件大小监控阈值（50MB），超过时强制 checkpoint 防止磁盘波动
WAL_SIZE_THRESHOLD = 50 * 1024 * 1024

# [改进/1.0.9] 数据库文件大小告警阈值（MB）
DB_SIZE_WARNING_MB = 500
DB_SIZE_CRITICAL_MB = 1000


def monitor_wal_size():
    """[改进/1.0.9] 检查 WAL 文件大小，超过阈值时强制执行 checkpoint。

    正常情况下每天 00:30 会执行 checkpoint，但在高写入量场景下 WAL 可能在此期间暴涨。
    此任务每 2 小时检查一次，作为补充保护机制。
    """
    db_path = str(settings.database_url).replace("sqlite:///", "")
    wal_path = f"{db_path}-wal"
    if not os.path.exists(wal_path):
        return {"wal_size_mb": 0.0, "triggered": False}
    try:
        wal_size = os.path.getsize(wal_path)
        triggered = False
        if wal_size > WAL_SIZE_THRESHOLD:
            logger.warning(
                f"WAL 文件过大 ({wal_size / 1024 / 1024:.1f}MB > {WAL_SIZE_THRESHOLD // 1024 // 1024}MB)，"
                "立即执行 checkpoint(TRUNCATE)"
            )
            from app.database import engine
            with engine.connect() as conn:
                conn.execute(text("PRAGMA wal_checkpoint(TRUNCATE)"))
            # [修正 2026-09-19] 补上下文：与例行的 checkpoint_wal 任务区分开
            # （两处原文案完全相同，排查时无法判断是例行执行还是超阈值触发）
            logger.info("WAL 超过阈值，已执行 checkpoint(TRUNCATE)")
            triggered = True
        # [新增 2026-10-16] 返回水位判定与是否触发回收，供自动运维页展示
        return {"wal_size_mb": round(wal_size / 1024 / 1024, 2), "triggered": triggered}
    except Exception as e:
        logger.warning(f"监控 WAL 大小失败: {e}", exc_info=True)  # [修正 2026-09-19] ERROR → WARN（定时监控任务）


# [改进] 告警通知去重窗口（秒）：同一级别告警在窗口内不重复发通知，
# 避免每次定时检查都重复骚扰，仅在该级别告警状态持续/变化时通知。
ALERT_NOTIFY_DEDUP_SECONDS = 6 * 3600  # 6 小时

# [改进] 记录各告警级别最近一次发送通知的时间，用于去重。
_alert_notify_times: dict[str, float] = {}


def _notify_system_admins(title: str, content: str, level: str):
    """[改进] 将系统级告警（磁盘/数据库）写入 Notification 表通知给系统管理员。

    - 发送对象：拥有 system.config 或 system.backup 权限的活跃用户（基于权限表，
      而非角色名硬编码，与 notify_super_admins 保持一致）。
    - 去重：同级别告警在 ALERT_NOTIFY_DEDUP_SECONDS 窗口内不重复发送，
      防止每 6 小时/每日定时检查重复骚扰；但若级别升级（warning→critical）会立即发送。
    """
    import time as _time
    now = _time.time()
    last = _alert_notify_times.get(level, 0.0)
    if now - last < ALERT_NOTIFY_DEDUP_SECONDS:
        return  # 窗口内已通知，去重
    try:
        from app.database import SessionLocal
        from app.models.user import User
        from app.dependencies import has_permission, PERM_SYSTEM_CONFIG, PERM_SYSTEM_BACKUP
        # [调整 2026-09-11] 系统告警并入站内信（统一收件箱）
        from app.services import message_service

        db = SessionLocal()
        try:
            active = db.query(User).filter(User.is_active == True).all()  # noqa: E712
            targets = [
                u.employee_id
                for u in active
                if has_permission(u, PERM_SYSTEM_CONFIG) or has_permission(u, PERM_SYSTEM_BACKUP)
            ]
            if targets:
                # [调整 2026-09-15] 统一走通知中心（事件：system.alert）：
                # 管理员可在「通知设置 → 系统告警」中关闭或调整文案；正文/标题按原文插入
                from app.services import notification_center
                notification_center.emit(
                    db, "system.alert",
                    context={"级别": level.upper(), "标题": title, "内容": content},
                    recipients=targets,
                    related_type="system_alert",
                    fallback_title=f"[{level.upper()}] {title}",
                    fallback_content=content,
                )
            db.commit()
            _alert_notify_times[level] = now
            if targets:
                logger.info(f"已发送系统告警通知 {len(targets)} 条: {title}")
        finally:
            db.close()
    except Exception as e:
        # 告警通知失败不能阻断主流程，仅记录日志
        # [修正 2026-09-19] ERROR → WARN：与本文件其他「通知类失败」等级保持一致
        # （创建预恢复备份 / WAL checkpoint / 释放连接 / 审计留痕失败均为 WARN）。
        # 通知失败本身不该触发告警，否则会形成「告警发不出去→再触发告警」的递归噪音。
        logger.warning(f"发送系统告警通知失败: {e}", exc_info=True)


def check_db_size():
    """[改进/1.0.9] 检查数据库主文件大小并记录告警日志 + 通知管理员。

    SQLite 数据库只会增大不会自动缩小（除非 VACUUM），
    此函数提供主动告警能力，便于运维人员及时处理。
    [改进] 超过阈值时除写日志外，还向系统管理员写入 Notification 表告警，
    避免仅落 7 天轮转日志无人查看。
    """
    db_path = str(settings.database_url).replace("sqlite:///", "")
    try:
        size_mb = os.path.getsize(db_path) / 1024 / 1024
        level = "normal"
        if size_mb > DB_SIZE_CRITICAL_MB:
            level = "critical"
            # [修正 2026-09-19] critical → error + 显式 [CRITICAL] 标注：
            # 统一到规范约定的四个等级（DEBUG/INFO/WARN/ERROR），
            # 由文案标明严重程度，避免第五个等级绕过既有的告警规则配置。
            logger.error(
                f"[CRITICAL] 数据库文件严重过大: {size_mb:.1f}MB (>{DB_SIZE_CRITICAL_MB}MB)，"
                "建议检查数据增长原因或手动执行 VACUUM"
            )
            _notify_system_admins(
                "数据库文件严重过大",
                f"数据库文件 {size_mb:.1f}MB（> {DB_SIZE_CRITICAL_MB}MB），"
                "建议检查数据增长原因或手动执行 VACUUM",
                "critical",
            )
        elif size_mb > DB_SIZE_WARNING_MB:
            level = "warning"
            logger.warning(f"数据库文件接近上限: {size_mb:.1f}MB (>{DB_SIZE_WARNING_MB}MB)")
            _notify_system_admins(
                "数据库文件接近上限",
                f"数据库文件 {size_mb:.1f}MB（> {DB_SIZE_WARNING_MB}MB），建议近期处理",
                "warning",
            )
        else:
            logger.debug(f"数据库文件大小正常: {size_mb:.1f}MB")
        # [新增 2026-10-16] 返回水位判定，供自动运维页手动执行时展示
        return {"db_size_mb": round(size_mb, 2), "level": level}
    except Exception as e:
        logger.warning(f"检查数据库大小失败: {e}", exc_info=True)  # [修正 2026-09-19] ERROR → WARN（定时巡检任务）


def check_disk_space():
    """每日检查磁盘可用空间，低于阈值则记录告警 + 通知管理员。
    
    SQLite 在磁盘满时会报 "database is locked" 错误，
    提前告警可让运维在问题发生前介入清理。
    [改进] 低于阈值时除写日志外，还向系统管理员写入 Notification 表告警，
    避免仅落 7 天轮转日志无人查看。
    """
    try:
        data_root_str = str(DATA_ROOT)
        usage = shutil.disk_usage(data_root_str)
        free_gb = usage.free / (1024 ** 3)
        total_gb = usage.total / (1024 ** 3)
        pct = usage.free / usage.total * 100
        level = "normal"
        if pct < 10:
            level = "critical"
            # [修正 2026-09-19] critical → error + [CRITICAL] 标注（同上，统一等级体系）
            logger.error(
                f"[CRITICAL] 磁盘可用空间严重不足: {free_gb:.1f}GB/{total_gb:.1f}GB ({pct:.1f}%)，"
                f"请立即清理！否则数据库将无法写入。"
            )
            _notify_system_admins(
                "磁盘空间严重不足",
                f"磁盘可用空间仅剩 {free_gb:.1f}GB/{total_gb:.1f}GB（{pct:.1f}%），"
                "请立即清理！否则数据库将无法写入",
                "critical",
            )
        elif pct < 20:
            level = "warning"
            logger.warning(
                f"磁盘可用空间偏低: {free_gb:.1f}GB/{total_gb:.1f}GB ({pct:.1f}%)，"
                f"建议近期清理。"
            )
            _notify_system_admins(
                "磁盘空间偏低",
                f"磁盘可用空间 {free_gb:.1f}GB/{total_gb:.1f}GB（{pct:.1f}%），建议近期清理",
                "warning",
            )
        else:
            logger.info(f"磁盘空间正常: {free_gb:.1f}GB/{total_gb:.1f}GB ({pct:.1f}%)")
        # [新增 2026-10-16] 返回水位判定，供自动运维页手动执行时展示
        return {
            "free_gb": round(free_gb, 2),
            "total_gb": round(total_gb, 2),
            "used_pct": round(100 - pct, 1),
            "level": level,
        }
    except Exception as e:
        logger.warning(f"磁盘空间检查失败（非致命）: {e}", exc_info=True)
        return {"ok": False}


def vacuum_database():
    """每月 VACUUM 回收数据库空闲空间。

    SQLite 的 DELETE 操作仅标记页面为空闲，不会缩减数据库文件大小。
    长期运行后数据库文件会持续膨胀，VACUUM 可将其压缩至实际数据大小。
    注意：VACUUM 需要约 2 倍数据库大小的临时磁盘空间，执行期间数据库会被锁定。
    """
    try:
        from app.database import engine
        with engine.connect() as conn:
            conn.execute(text("VACUUM"))
        logger.info("VACUUM 完成，数据库空间已回收")
        return {"ok": True}   # [新增 2026-10-16] 供自动运维页展示执行结果
    except Exception as e:
        logger.warning(f"VACUUM 失败（非致命）: {e}", exc_info=True)
        return {"ok": False}


def clean_old_audit_logs():
    """清理 90 天前的审计日志，防止 ModificationHistory 表无限增长。
    
    审计日志用于追溯数据变更历史，但超过 90 天的记录在实际运维中极少查阅，
    持续累积会影响查询性能并占用磁盘空间。
    """
    try:
        from app.database import SessionLocal
        from app.models.audit_log import ModificationHistory

        deadline = utc_now() - timedelta(days=90)
        db = SessionLocal()
        try:
            deleted = db.query(ModificationHistory).filter(
                ModificationHistory.modified_at < deadline
            ).delete()
            db.commit()
            if deleted:
                logger.info(f"已清理 {deleted} 条过期审计日志（90天前）")
            # [新增 2026-10-16] 返回清理数量，供自动运维页手动执行时展示结果
            return {"deleted": deleted}
        finally:
            db.close()
    except Exception as e:
        logger.warning(f"清理过期审计日志失败: {e}", exc_info=True)  # [修正 2026-09-19] ERROR → WARN（定时清理，可重跑）


# [改进] 通知保留天数策略：
# - 已读通知：保留 30 天（用户已读，无再查阅价值，优先清理）
# - 未读通知：保留 90 天（用户可能尚未查看，需更长保留期，避免过早删除）
# 卡片上传/信息变更等场景每次为多个用户各插一条通知（chunk_upload.py:475-493），
# 长期累积会占库空间，需定时清理。
NOTIFICATION_READ_RETENTION_DAYS = 30
NOTIFICATION_UNREAD_RETENTION_DAYS = 90


def clean_old_notifications():
    """清理过期的系统通知，防止 notifications 表无限增长。

    通知由卡片上传、信息变更等操作为多个用户批量生成（chunk_upload.py:475-493），
    长期累积占用数据库空间并拖慢查询。清理策略（均相对创建时间 created_at）：
      - 已读通知保留 30 天
      - 未读通知保留 90 天
    未读通知保留更久，避免误删用户尚未查看的重要通知。
    """
    try:
        from app.database import SessionLocal
        # [调整 2026-09-11] 通知已并入站内信：改为清理 message_recipients 收件记录
        from app.models.message import Message, MessageRecipient

        now = utc_now()
        read_deadline = now - timedelta(days=NOTIFICATION_READ_RETENTION_DAYS)
        unread_deadline = now - timedelta(days=NOTIFICATION_UNREAD_RETENTION_DAYS)
        db = SessionLocal()
        try:
            # 先清理过期的已读收件记录（30 天）
            read_deleted = db.query(MessageRecipient).filter(
                MessageRecipient.is_read == True,  # noqa: E712
                MessageRecipient.created_at < read_deadline,
            ).delete(synchronize_session=False)
            # 再清理过期的未读收件记录（90 天）
            unread_deleted = db.query(MessageRecipient).filter(
                MessageRecipient.is_read == False,  # noqa: E712
                MessageRecipient.created_at < unread_deadline,
            ).delete(synchronize_session=False)
            # 收件记录清空后，删除已无任何收件人的孤立消息（消息主体与收件记录分离存储）
            orphan_deleted = db.query(Message).filter(
                ~Message.recipients.any()
            ).delete(synchronize_session=False)
            db.commit()
            if read_deleted or unread_deleted:
                logger.info(
                    f"已清理过期站内信: 已读 {read_deleted} 条（{NOTIFICATION_READ_RETENTION_DAYS}天前），"
                    f"未读 {unread_deleted} 条（{NOTIFICATION_UNREAD_RETENTION_DAYS}天前），"
                    f"孤立消息 {orphan_deleted} 条"
                )
            # [新增 2026-10-16] 返回清理数量，供自动运维页手动执行时展示结果
            return {
                "read_msgs": read_deleted,
                "unread_msgs": unread_deleted,
                "orphan_msgs": orphan_deleted,
            }
        finally:
            db.close()
    except Exception as e:
        logger.warning(f"清理过期通知失败: {e}", exc_info=True)  # [修正 2026-09-19] ERROR → WARN（定时清理，可重跑）


def clean_old_regulation_history():
    """[新增] 清理超过 3 年的制度历史版本，防止 regulation_history 表无限增长。

    每次修改制度都会生成一条历史版本记录（含版本号+完整内容快照），
    长期累积占用数据库空间。仅清理 edited_at 超过 3 年（1095 天）的记录。
    """
    try:
        from app.database import SessionLocal
        from app.models.regulation import RegulationHistory

        now = utc_now()
        deadline = now - timedelta(days=1095)
        db = SessionLocal()
        try:
            deleted = db.query(RegulationHistory).filter(
                RegulationHistory.edited_at < deadline,
            ).delete(synchronize_session=False)
            db.commit()
            if deleted:
                logger.info(f"已清理 {deleted} 条超过3年的制度历史版本（{deadline.strftime('%Y-%m-%d')} 前）")
            # [新增 2026-10-16] 返回清理数量，供自动运维页手动执行时展示结果
            return {"history": deleted}
        finally:
            db.close()
    except Exception as e:
        logger.warning(f"清理制度历史版本失败: {e}", exc_info=True)  # [修正 2026-09-19] ERROR → WARN（定时清理，可重跑）


# [修复/问题16] 显式指定时区，不依赖服务器本地时区。
# 原为 UTC（cron 按 UTC 填写，注释里再换算成北京时间）。
# [调整 2026-10-16] 改为**北京时间固定偏移 +08:00**：
#   需求「自动运维执行计划支持用户自定义执行时间和执行周期」要求"用户填什么就是什么"，
#   而按 UTC 填写时跨日会出问题 —— 例如"每月 1 日 00:15（北京）"换算成 UTC 是
#   上月最后一天 16:15，普通 cron 无法表达（需要"每月最后一天"这种非固定语义）。
#   中国无夏令时，固定 +08:00 无歧义；同时作业注册表中的计划描述与实际触发时刻
#   完全一致，不再需要人工换算，也就不会再出现"注释与行为差 8 小时"这类事故。
#   （BEIJING_TZ 复用文件开头的定义）
scheduler = BackgroundScheduler(timezone=BEIJING_TZ)


# [新增 2026-10-16] 限流记录清理的模块级入口。
# 原先写成 start_scheduler 内的闭包，只能被调度器调用、无法手动执行；
# 抽成模块级函数后，「系统设置 → 自动运维」才能把它作为一项手动作业暴露出去。
def prune_rate_limits_job() -> dict:
    """清理过期的登录/刷新限流记录（限流已改为数据库存储）。"""
    from app.database import SessionLocal
    from app.services.auth_service import prune_rate_limits

    db = SessionLocal()
    try:
        return {"rate_limits": prune_rate_limits(db)}
    except Exception as e:
        logger.warning(f"清理过期限流记录失败: {e}", exc_info=True)  # [修正 2026-09-19] ERROR → WARN（定时清理，可重跑）
        return {"ok": False}
    finally:
        db.close()


def notify_resigned_accounts():
    """[新增 2026-09-11] 离职保留期提醒

    离职满 `RESIGN_RETENTION_DAYS`（默认 180 天 ≈ 6 个月）后，其档案按策略
    「仅保留统计」（不再出现在「离职人员」明细里），并通过**站内信**私信全部
    超级管理员，提醒手动删除该员工的登录账号——删除账号会级联清理人员档案，
    最终只留下统计口径与操作日志留痕。

    - 同一员工只提醒一次（写入 `staff.account_notice_at`，避免反复打扰）；
    - 系统中若无启用的超级管理员则跳过（记日志），下次运行会自动重试。
    """
    try:
        from app.database import SessionLocal
        from app.dependencies import ROLE_SUPER_ADMIN
        from app.models.staff import Staff
        from app.models.user import User
        from app.services import message_service
        from app.services.staff_service import RESIGN_RETENTION_DAYS

        db = SessionLocal()
        try:
            cutoff = utc_now() - timedelta(days=RESIGN_RETENTION_DAYS)
            candidates = (
                db.query(Staff)
                .filter(Staff.status == "resigned", Staff.account_notice_at.is_(None))
                .all()
            )
            # 历史数据兼容：resigned_at 为空时以 updated_at 近似离职时间
            targets = [
                s for s in candidates
                if (s.resigned_at or s.updated_at) and (s.resigned_at or s.updated_at) <= cutoff
            ]
            if not targets:
                return

            # [调整 2026-10-17] 多角色：备份完成通知按关联表找超管
            from app.dependencies import role_members_filter
            admins = [
                u.employee_id for u in db.query(User).filter(
                    role_members_filter(db, ROLE_SUPER_ADMIN),
                    User.is_active == True,  # noqa: E712
                ).all()
            ]
            if not admins:
                logger.warning("离职档案清理提醒：系统内无启用的超级管理员，本次跳过（下次运行重试）")
                return

            shown = "、".join(f"{s.name}（{s.employee_id}）" for s in targets[:20])
            more = f" 等共 {len(targets)} 人" if len(targets) > 20 else ""
            content = (
                f"以下员工离职已满 {RESIGN_RETENTION_DAYS} 天（约 6 个月），按保留期策略"
                f"其档案已仅保留统计：{shown}{more}。<br/>"
                f"请前往「用户管理」手动删除其登录账号（删除账号会一并清理人员档案，"
                f"离职人数等统计不受影响）。"
            )
            # [调整 2026-09-15] 统一走通知中心（事件：system.resign_cleanup）
            from app.services import notification_center
            notification_center.emit(
                db, "system.resign_cleanup",
                context={
                    "保留天数": RESIGN_RETENTION_DAYS,
                    "名单": shown,
                    "更多": more,
                },
                recipients=admins,
                related_type="system_alert",
                fallback_title="离职档案清理提醒",
                fallback_content=content,
            )
            now = utc_now()
            for s in targets:
                s.account_notice_at = now
            db.commit()
            logger.info(
                "离职档案清理提醒已发送给 %d 名超级管理员，涉及 %d 名离职员工",
                len(admins), len(targets),
            )
        finally:
            db.close()
    except Exception as e:
        logger.warning(f"离职档案清理提醒失败（不影响其他任务）: {e}", exc_info=True)


def start_scheduler():
    """启动定时调度器。

    [重构 2026-10-16] 作业清单不再写在本函数里，而是集中登记在
    `services/ops_registry.JOBS` —— 定时调度、「系统设置 → 自动运维」页面、
    手动执行三处共用同一份清单，本函数只负责"按生效计划注册 + 挂事件监听器"。

    这样做的收益：
      - 新增/调整运维任务只改一处，不会出现"页面列了但没调度"或"调度了但页面看不到"；
      - 页面上「立即执行」调用的就是调度器执行的同一个函数，行为完全一致；
      - 用户自定义的执行计划（存于 system_configs）在启动时即生效，无需改代码。

    时区：调度器固定北京时间（+08:00，见本文件上方 scheduler 定义），
    作业清单中的 default_schedule 也按北京时间填写，**不做任何时区换算**。
    """
    if scheduler.get_jobs():
        logger.info("调度器已有作业，跳过初始化")
        return

    from app.database import SessionLocal
    from app.services import ops_registry, ops_schedule_service

    # 读取生效计划：先把当前默认值固化为配置（仅补缺失），再读取。
    # [新增 2026-11-05] 固化后线上执行计划不随版本更新变化（升级只新增缺失作业）。
    db = SessionLocal()
    try:
        solidified = ops_schedule_service.materialize_defaults(db)
        if solidified:
            db.commit()
            logger.info("已固化 %d 个运维作业的默认执行计划（后续升级不再变更）", solidified)
        overrides = ops_schedule_service.load_overrides(db)
    except Exception as e:
        logger.warning(f"读取自定义运维计划失败，本次全部使用默认计划: {e}", exc_info=True)
        overrides = {}
    finally:
        db.close()

    registered = 0
    skipped_disabled = 0
    failed: list[str] = []
    for job in ops_registry.iter_jobs():
        schedule = ops_schedule_service.get_effective(None, job, overrides)
        if not schedule.get("enabled", True):
            skipped_disabled += 1
            logger.info(f"运维作业已按配置停用，跳过注册: {job['id']}")
            continue
        try:
            kind, kwargs = ops_schedule_service.build_trigger_kwargs(schedule)
            # [安全 2026-12-09] serial 作业的定时注册也要走串行锁（原先只有手动执行走），
            # 否则定时备份 / VACUUM 会与手动执行、导出打包并发争抢 SQLite 写锁。
            func = ops_registry.resolve_scheduled_callable(job)
            if job.get("run_at_startup"):
                # 启动后立即先跑一次（如过期导出包清理，避免重启后白白积压一小时）。
                # 用带时区的 now()：调度器是 +08:00，传 naive 时间会被按北京时区解释，
                # 而容器本地时钟通常是 UTC，会凭空推迟 8 小时。
                kwargs = dict(kwargs)
                kwargs["next_run_time"] = datetime.now(timezone.utc)
            scheduler.add_job(func, kind, id=job["id"], replace_existing=True, **kwargs)
            registered += 1
        except Exception as e:
            # 单个作业注册失败不阻断其余作业：否则一处笔误会让全部自动运维停摆，
            # 且这种故障只在启动日志里，极易被忽略。
            logger.error(f"注册运维作业失败 job={job['id']}: {e}", exc_info=True)
            failed.append(job["id"])

    # 记录定时执行结果（成功/失败/耗时）并写运维台账，供自动运维页展示「上次执行」
    ops_registry.attach_scheduler_listener(scheduler)

    scheduler.start()

    jobs = scheduler.get_jobs()
    job_info = ", ".join([f"{j.id}→{j.next_run_time.strftime('%m-%d %H:%M')}" for j in jobs])
    logger.info(
        f"定时调度器已启动（注册 {registered} 个"
        + (f"，按配置停用 {skipped_disabled} 个" if skipped_disabled else "")
        + f"）: {job_info}"
    )
    if failed:
        logger.error(f"以下运维作业注册失败、相关功能不可用: {', '.join(failed)}")


def stop_scheduler():
    """停止调度器"""
    if scheduler.running:
        scheduler.shutdown(wait=False)
