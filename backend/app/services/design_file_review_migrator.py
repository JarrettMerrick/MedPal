# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""设计文件逐份审核的存量数据回填

[新增 2026-11-04] 背景：审核粒度从「任务级」下沉到「文件级」后，
新规则是「审核通过才进文件管理」。存量数据没有审核状态，直接按新规则
会导致线上已存在、已被引用的文件从文件管理里消失。

处理策略（现场确认：决策 3A）：
    - 存量 design_file 附件一律视为「已通过」（review_status=approved），
      保留其在文件管理中的既有可见性；
    - 已入库的 design_files 反查来源任务/附件，补齐 source_task_id /
      source_attachment_id，便于列表显示来源并可跳转。

幂等：仅处理 review_status 为空、source_task_id 为空的记录，重复启动无副作用。
"""

import logging

from sqlalchemy.orm import Session

from app.utils import utc_now

logger = logging.getLogger(__name__)

_PURPOSE_DESIGN_FILE = "design_file"
_REVIEW_APPROVED = "approved"


def backfill_design_file_reviews(db: Session) -> dict:
    """回填存量设计文件的审核状态与文件库溯源字段。"""
    from app.models.design_file import DesignFile
    from app.models.task import DesignTaskAttachment

    # 1) 存量设计文件附件 → 已通过
    legacy = (
        db.query(DesignTaskAttachment)
        .filter(
            DesignTaskAttachment.purpose == _PURPOSE_DESIGN_FILE,
            DesignTaskAttachment.review_status.is_(None),
        )
        .all()
    )
    now = utc_now()
    for row in legacy:
        row.review_status = _REVIEW_APPROVED
        row.review_round = row.review_round or 1
        row.reviewed_at = now

    # 2) 文件库溯源：按 stored_path 反查任务附件（一次性取全量，避免循环内单查）
    linked = 0
    orphans = db.query(DesignFile).filter(DesignFile.source_task_id.is_(None)).all()
    if orphans:
        paths = (
            db.query(
                DesignTaskAttachment.id,
                DesignTaskAttachment.task_id,
                DesignTaskAttachment.file_path,
            )
            .filter(DesignTaskAttachment.purpose == _PURPOSE_DESIGN_FILE)
            .all()
        )
        by_path = {}
        for attachment_id, task_id, file_path in paths:
            stored = (file_path or "").lstrip("/")
            if stored.startswith("uploads/"):
                stored = stored[len("uploads/"):]
            by_path[stored] = (attachment_id, task_id)
        for item in orphans:
            hit = by_path.get((item.stored_path or "").lstrip("/"))
            if hit:
                item.source_attachment_id, item.source_task_id = hit
                linked += 1

    db.commit()
    result = {"approved": len(legacy), "linked": linked}
    if any(result.values()):
        logger.info("[design-file-review] 存量回填完成 %s", result)
    return result
