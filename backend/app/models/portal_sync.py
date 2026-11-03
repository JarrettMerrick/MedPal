# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-10-30] 外网协作站（Portal）同步模型

跨网链路：内网生成 baseline → U 盘摆渡 → 外网 Portal → 回传 uplink → 内网导入。
本模块只保存"摆渡过程"的元数据，业务数据仍写 design_tasks / signage_inspections。

四张表：
  portal_baseline            基线包历史（版本 / 哈希 / 条数 / 范围）
  portal_import_batch        回传包导入批次（进度 / 统计 / 报告）
  portal_import_item         逐条导入结果（失败可追溯）
  portal_external_user       外网账号 ↔ 内网工号映射（baseline 的人员来源）
  portal_inspection_review   异常巡检待确认（清单外 / 越权 / 台账不存在）
"""

from sqlalchemy import Boolean, Column, DateTime, Integer, String, Text, UniqueConstraint
from sqlalchemy.sql import func

from app.database import Base


class PortalBaseline(Base):
    __tablename__ = "portal_baseline"

    id = Column(Integer, primary_key=True)
    baseline_version = Column(String(64), nullable=False, unique=True)
    package_name = Column(String(200))
    file_path = Column(String(500))
    file_hash = Column(String(64))
    package_bytes = Column(Integer, default=0)
    dict_version = Column(String(64))
    generated_at = Column(DateTime)
    expires_at = Column(DateTime)
    operator = Column(String(20))
    task_count = Column(Integer, default=0)
    target_count = Column(Integer, default=0)
    user_count = Column(Integer, default=0)
    attachment_count = Column(Integer, default=0)
    filters = Column(Text)
    status = Column(String(20), default="active")
    created_at = Column(DateTime, default=func.now())


class PortalBaselineSeq(Base):
    """[新增 2026-11-02] 基线版本持久化计数器（按日）。

    删除基线历史后计数器不回退，保证版本号单调递增、可安全删除最新基线。
    """
    __tablename__ = "portal_baseline_seq"

    day = Column(String(8), primary_key=True)
    seq = Column(Integer, nullable=False, default=0)
    updated_at = Column(DateTime, default=func.now(), onupdate=func.now())


class PortalImportBatch(Base):
    __tablename__ = "portal_import_batch"
    __table_args__ = (
        UniqueConstraint("package_hash", name="uq_portal_batch_hash"),
    )

    id = Column(Integer, primary_key=True)
    package_name = Column(String(200), nullable=False)
    package_type = Column(String(20), nullable=False, default="uplink")
    package_hash = Column(String(64), nullable=False)
    package_bytes = Column(Integer, default=0)
    group_id = Column(String(64))
    part_no = Column(Integer, default=1)
    part_total = Column(Integer, default=1)
    schema_version = Column(String(20))
    baseline_version = Column(String(64))
    dict_version = Column(String(64))
    total_tasks = Column(Integer, default=0)
    created_tasks = Column(Integer, default=0)
    skipped_tasks = Column(Integer, default=0)
    failed_tasks = Column(Integer, default=0)
    total_files = Column(Integer, default=0)
    created_files = Column(Integer, default=0)
    failed_files = Column(Integer, default=0)
    total_inspections = Column(Integer, default=0)
    created_inspections = Column(Integer, default=0)
    skipped_inspections = Column(Integer, default=0)
    failed_inspections = Column(Integer, default=0)
    review_inspections = Column(Integer, default=0)
    progress = Column(Integer, default=0)
    attempt = Column(Integer, default=1)
    status = Column(String(20), default="pending")
    operator = Column(String(20))
    time_mode = Column(String(20), default="import")
    owner_mode = Column(String(20), default="submitter")
    default_owner = Column(String(64))
    error_detail = Column(Text)
    report_path = Column(String(500))
    receipt_path = Column(String(500))
    created_at = Column(DateTime, default=func.now())
    finished_at = Column(DateTime)


class PortalImportItem(Base):
    __tablename__ = "portal_import_item"

    id = Column(Integer, primary_key=True)
    batch_id = Column(Integer, nullable=False, index=True)
    module = Column(String(20), nullable=False)
    external_ref = Column(String(64))
    business_key = Column(String(100))
    action = Column(String(20), nullable=False)
    reason = Column(String(500))
    payload_digest = Column(String(64))
    created_at = Column(DateTime, default=func.now())


class PortalExternalUser(Base):
    __tablename__ = "portal_external_user"

    id = Column(Integer, primary_key=True)
    username = Column(String(64), nullable=False, unique=True)
    employee_id = Column(String(64), index=True)
    display_name = Column(String(100))
    department = Column(String(100))
    roles = Column(String(100), default="designer")
    scope_json = Column(Text)
    is_active = Column(Boolean, nullable=False, default=True, server_default="1")
    created_by = Column(String(20))
    created_at = Column(DateTime, default=func.now())
    updated_at = Column(DateTime, default=func.now(), onupdate=func.now())


class PortalInspectionReview(Base):
    __tablename__ = "portal_inspection_review"

    id = Column(Integer, primary_key=True)
    batch_id = Column(Integer, index=True)
    external_ref = Column(String(64), index=True)
    signage_code = Column(String(50))
    baseline_version = Column(String(64))
    result = Column(String(20))
    notes = Column(Text)
    photo = Column(String(500))
    inspector = Column(String(20))
    inspected_at = Column(DateTime)
    device_id = Column(String(64))
    reason = Column(String(200))
    status = Column(String(20), default="pending", index=True)
    handled_by = Column(String(20))
    handled_at = Column(DateTime)
    created_at = Column(DateTime, default=func.now())
