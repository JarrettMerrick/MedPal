# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""公告版本号字段下线迁移（幂等）。

[调整 2026-10-21] 需求变更：系统公告取消「版本号」字段。

为什么必须写迁移：
    `announcements.version` 在建表时是 **NOT NULL**。仅把模型里的列删掉，
    存量库（1.2.7 之前创建）仍保留该列，后续发布公告的 INSERT 不再提供 version，
    SQLite 会直接抛 `IntegrityError: NOT NULL constraint failed`，
    表现为「超级管理员发布公告失败」。因此必须显式删列，而不只是改模型。

与 schema_sync 的分工：
    schema_sync 明确只做**增量加法**（建缺表、补缺列，绝不删列），
    删列属于有损操作，单独放在本模块，由启动流程显式调用。

幂等：列不存在（新库或已删除）时直接返回 False，不产生任何写入。
异常吞掉并记 WARN：一次失败的删列不应阻断应用启动（公告可读、仅发布会受影响）。
"""

import logging

from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

logger = logging.getLogger("announcement_migration")

TABLE_NAME = "announcements"
COLUMN_NAME = "version"


def drop_legacy_announcement_version(db: Session) -> bool:
    """删除存量库中的 announcements.version 列。

    返回 True 表示本次真的执行了删列；False 表示无需处理或已失败。
    """
    try:
        insp = inspect(db.get_bind())
        if TABLE_NAME not in insp.get_table_names():
            return False
        columns = {c["name"] for c in insp.get_columns(TABLE_NAME)}
        if COLUMN_NAME not in columns:
            return False

        db.execute(text(f"ALTER TABLE {TABLE_NAME} DROP COLUMN {COLUMN_NAME}"))
        db.commit()
        logger.info("公告迁移：已删除 %s.%s 列（版本号字段下线）", TABLE_NAME, COLUMN_NAME)
        return True
    except Exception as exc:  # noqa: BLE001 迁移失败不得阻断启动
        db.rollback()
        # WARN 而非 ERROR：属可预知且已规划的降级分支（如 SQLite 版本过旧不支持 DROP COLUMN），
        # 不触发告警；管理员重新发布公告会失败，此处给出明确排查方向。
        logger.warning(
            "公告迁移：删除 %s.%s 列失败（不影响启动，但发布公告会报 NOT NULL；"
            "请检查 SQLite 版本是否 >= 3.35）: %s",
            TABLE_NAME, COLUMN_NAME, exc, exc_info=True,
        )
        return False
