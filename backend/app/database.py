# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

import logging
import os

from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.config import settings

logger = logging.getLogger("database")


def ensure_sqlite_dir(url: str) -> None:
    """确保 SQLite 数据库文件所在目录存在。

    [新增 2026-09-10] 首次部署时 data/ 目录可能尚不存在，
    若不预先创建，引擎建立连接时会直接报 "unable to open database file"。
    此处只负责建目录；数据库文件本身由 SQLAlchemy 首次连接时自动创建。
    """
    if not url.startswith("sqlite:///"):
        return
    db_path = url[len("sqlite:///"):]
    if not db_path or db_path == ":memory:":
        return
    db_dir = os.path.dirname(os.path.abspath(db_path))
    if db_dir and not os.path.isdir(db_dir):
        os.makedirs(db_dir, exist_ok=True)
        logger.info("数据库目录不存在，已自动创建: %s", db_dir)


ensure_sqlite_dir(settings.database_url)

engine = create_engine(
    settings.database_url,
    connect_args={"check_same_thread": False},
    echo=False,
    # [改进/1.0.9] SQLite 连接池优化参数
    #   - pool_size: 连接池常驻连接数（SQLite 写操作串行化，5-10 足够）
    #   - max_overflow: 峰值时可额外创建的连接数
    #   - pool_timeout: 获取连接的最大等待时间（秒），防止请求无限阻塞
    #   - pool_recycle: 连接回收时间（秒），防止 stale connection 导致的查询异常
    #   - pool_pre_ping: 使用连接前自动检测有效性，避免因 SQLite 锁导致的静默失败
    pool_size=10,
    max_overflow=20,
    pool_timeout=30,
    pool_recycle=1800,
    pool_pre_ping=True,
)


# [改进] 使用 connect 事件监听器，确保每个新连接都自动设置 PRAGMA
# 原方案仅在启动时设置一次，busy_timeout/synchronous/foreign_keys 等会话级参数不会继承
@event.listens_for(engine, "connect")
def _set_connection_pragma(dbapi_connection, connection_record):
    """每个新数据库连接自动设置 SQLite PRAGMA 参数

    [改进/部署] journal_mode 由 settings.sqlite_wal_enabled 控制：
    - 开启：WAL 模式（Linux 生产环境）
    - 关闭：DELETE 模式（Windows Docker Desktop 挂载卷，WAL 会报 disk I/O error）
    """
    cursor = dbapi_connection.cursor()
    if settings.sqlite_wal_enabled:
        cursor.execute("PRAGMA journal_mode=WAL")        # 持久化，显式设置无害
    else:
        cursor.execute("PRAGMA journal_mode=DELETE")     # Windows Docker 挂载卷回退模式
    cursor.execute("PRAGMA busy_timeout=5000")        # 写锁等待 5 秒而非立即报 database is locked
    cursor.execute("PRAGMA synchronous=NORMAL")       # 平衡速度与安全性
    cursor.execute("PRAGMA foreign_keys=ON")          # 外键约束
    cursor.execute("PRAGMA cache_size=-8000")         # 缓存 8MB（默认 -2000=2MB）
    cursor.execute("PRAGMA temp_store=MEMORY")        # 临时表放内存，减少磁盘 I/O
    cursor.close()


def register_engine_pragma_events(target_engine):
    """为指定引擎注册 connect 事件，确保每个连接都应用 PRAGMA。
    
    适用场景：restore_backup 重建引擎后需重新注册事件监听器。
    
    Args:
        target_engine: SQLAlchemy Engine 对象
    """
    @event.listens_for(target_engine, "connect")
    def _pragma(dbapi_connection, connection_record):
        cursor = dbapi_connection.cursor()
        # [改进/部署] 与 _set_connection_pragma 保持一致，受 sqlite_wal_enabled 控制
        if settings.sqlite_wal_enabled:
            cursor.execute("PRAGMA journal_mode=WAL")
        else:
            cursor.execute("PRAGMA journal_mode=DELETE")
        cursor.execute("PRAGMA busy_timeout=5000")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA cache_size=-8000")
        cursor.execute("PRAGMA temp_store=MEMORY")
        cursor.close()


# [新增 2026-10-23] 业务索引：create_all 只建表，不会给「已存在的表」补建索引。
# 标识存量盘点后（约 3 万条）以下查询会明显变慢，必须在启动时幂等补齐。
#   ux_signages_external_ref —— 采集包导入的记录级幂等键（唯一索引，允许多个 NULL）
#   ix_signages_loc          —— 标识列表按院区/楼栋/楼层筛选
#   ix_signages_category     —— 分类筛选与总览统计
#   ix_signages_captured_at  —— 按现场采集日期统计进度
_EXTRA_INDEX_DDL = (
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_signages_external_ref ON signages(external_ref)",
    "CREATE INDEX IF NOT EXISTS ix_signages_loc ON signages(campus, building, floor)",
    "CREATE INDEX IF NOT EXISTS ix_signages_category ON signages(category)",
    "CREATE INDEX IF NOT EXISTS ix_signages_captured_at ON signages(captured_at)",
    # [新增 2026-10-30] 外网协作站：记录级幂等键与来源查询
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_design_tasks_external_ref ON design_tasks(external_ref)",
    "CREATE INDEX IF NOT EXISTS ix_design_tasks_external_no ON design_tasks(external_no)",
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_task_attachments_external_ref ON design_task_attachments(external_ref)",
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_signage_inspections_external_ref ON signage_inspections(external_ref)",
    "CREATE INDEX IF NOT EXISTS ix_signage_inspections_signage_time ON signage_inspections(signage_id, inspected_at)",
    "CREATE INDEX IF NOT EXISTS ix_signage_inspections_baseline ON signage_inspections(baseline_version)",
)


def ensure_extra_indexes() -> list[str]:
    """幂等创建业务索引，返回本次新建的索引名。

    - 表不存在时跳过（新库由 create_all 建表后，下次启动自然补上）；
    - 单条 DDL 失败只记 WARN，绝不影响启动（索引缺失只影响性能，不影响正确性）。
    """
    created: list[str] = []
    with engine.connect() as conn:
        for ddl in _EXTRA_INDEX_DDL:
            try:
                index_name, rest = ddl.split("IF NOT EXISTS ", 1)[1].split(" ON ", 1)
                index_name = index_name.strip()
                table_name = rest.split("(", 1)[0].strip()
                table_exists = conn.execute(
                    text("SELECT 1 FROM sqlite_master WHERE type='table' AND name=:n"),
                    {"n": table_name},
                ).fetchone()
                if not table_exists:
                    continue
                index_exists = conn.execute(
                    text("SELECT 1 FROM sqlite_master WHERE type='index' AND name=:n"),
                    {"n": index_name},
                ).fetchone()
                conn.execute(text(ddl))
                conn.commit()
                if not index_exists:
                    created.append(index_name)
            except Exception as e:
                logger.warning("创建业务索引失败（不影响启动）: %s: %s", ddl, e, exc_info=True)
    return created


def init_database():
    """启动时数据库初始化：确保 journal 模式持久化并创建表结构

    [改进/部署] journal 模式由 settings.sqlite_wal_enabled 决定，
    与 connect 事件监听器保持一致。
    """
    journal_mode = "WAL" if settings.sqlite_wal_enabled else "DELETE"
    with engine.connect() as conn:
        conn.execute(text(f"PRAGMA journal_mode={journal_mode}"))
        conn.commit()
    logger.info("SQLite PRAGMA 已通过 connect 事件监听器自动应用到所有连接")
    logger.info(f"SQLite 配置: {journal_mode}模式, busy_timeout=5000ms, synchronous=NORMAL, cache_size=8MB, temp_store=MEMORY")

    # [新增 2026-10-23] 幂等补齐业务索引（如 ux_signages_external_ref）
    try:
        created_indexes = ensure_extra_indexes()
        if created_indexes:
            logger.info("业务索引已创建: %s", ", ".join(created_indexes))
    except Exception as e:
        logger.warning(f"业务索引初始化失败（不影响启动）: {e}", exc_info=True)


SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
