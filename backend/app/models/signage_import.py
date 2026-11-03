# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""[新增 2026-10-23] 标识采集包导入批次

背景：30,000 块存量标识由 3 名采集员在外网 H5 采集，按「一人一天一包」导出 zip，
经摆渡拷入内网后由管理员批量导入。本表用于：

  - 记录每个采集包的导入结果（总数 / 成功 / 跳过 / 失败）；
  - 承载异步任务的进度与状态，供前端轮询；
  - 以 file_hash 做整包级幂等，防止同一个包被重复导入；
  - 保留结果报告路径，便于把失败明细回传给采集员。
"""

from sqlalchemy import Column, DateTime, Integer, String, Text
from sqlalchemy.sql import func

from app.database import Base


class SignageImportBatch(Base):
    __tablename__ = "signage_import_batch"

    id = Column(Integer, primary_key=True)
    package_name = Column(String(200), nullable=False, comment="采集包文件名")
    # 整包级幂等键：sha256(包内容)。同一包重复上传直接拒绝
    file_hash = Column(String(64), nullable=False, index=True, comment="包内容 SHA256")
    package_bytes = Column(Integer, comment="包体积（字节）")

    total = Column(Integer, default=0, comment="包内记录总数")
    created = Column(Integer, default=0, comment="成功创建数")
    # [P4] on_conflict=update 时命中的重复记录会被更新（字段覆盖，编码不变）
    updated = Column(Integer, default=0, comment="更新数")
    skipped = Column(Integer, default=0, comment="跳过数（重复/冲突）")
    failed = Column(Integer, default=0, comment="失败数")
    progress = Column(Integer, default=0, comment="进度百分比 0-100")

    # pending / running / success / partial / failed
    status = Column(String(20), default="pending", comment="任务状态")
    operator = Column(String(20), comment="导入人工号")
    error_detail = Column(Text, comment="整包级失败原因")
    report_path = Column(String(500), comment="结果明细报告绝对路径")

    created_at = Column(DateTime, server_default=func.now())
    finished_at = Column(DateTime)
