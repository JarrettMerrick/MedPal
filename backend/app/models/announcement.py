# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""系统公告（登录弹窗 + 历史查阅）。

[新增 2026-10-20] 需求：
- 登录后自动弹出**最新一条未读公告**，展示满 5 秒且滚动到底部后才可点「我已阅读」；
- 「下次不再显示」按用户 + 公告记录，内容未更新前不再弹出；
- 每位注册用户可查看全部历史公告（未读加粗）；
- 超级管理员可修改/删除任意公告，且不改发布时间、不触发提醒。

设计说明：
- 公告正文为富文本 HTML（与站内信/制度一致，渲染走 RichTextContent）；
- [调整 2026-10-21] 已移除 `version` 版本号字段：发布次序由发布时间与 ID 表达即可，
  版本号在界面上没有实际用途（存量库由启动迁移 drop_legacy_announcement_version 删除该列）；
- `published_at` 只在创建时写入，编辑/删除不影响其它公告；
- 阅读状态与「不再显示」拆到 `announcement_reads`，按 (公告, 工号) 唯一，
  `muted_fingerprint` 记录用户勾选"不再显示"时的正文指纹：管理员后续修改内容后
  指纹不一致，公告会重新弹出（满足"内容未更新前不再弹出"）。
"""

from sqlalchemy import (
    Boolean, Column, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint,
)
from sqlalchemy.orm import relationship

from app.database import Base
from app.utils import utc_now


class Announcement(Base):
    __tablename__ = "announcements"

    id = Column(Integer, primary_key=True, autoincrement=True, comment="公告ID")
    title = Column(String(200), nullable=False, comment="公告标题")
    content = Column(Text, nullable=True, comment="公告正文（富文本 HTML）")
    published_at = Column(
        DateTime, nullable=False, default=utc_now, index=True,
        comment="发布时间（创建时写入，编辑/删除不改变）",
    )
    created_by = Column(String(20), nullable=True, comment="发布人工号")
    updated_by = Column(String(20), nullable=True, comment="最后修改人工号")
    created_at = Column(DateTime, default=utc_now, comment="创建时间")
    updated_at = Column(DateTime, default=utc_now, onupdate=utc_now, comment="最后修改时间")

    reads = relationship(
        "AnnouncementRead", back_populates="announcement",
        cascade="all, delete-orphan", passive_deletes=True,
    )


class AnnouncementRead(Base):
    __tablename__ = "announcement_reads"
    __table_args__ = (
        UniqueConstraint("announcement_id", "employee_id", name="uq_announcement_read_user"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True, comment="阅读记录ID")
    announcement_id = Column(
        Integer, ForeignKey("announcements.id", ondelete="CASCADE"),
        nullable=False, index=True, comment="公告ID",
    )
    employee_id = Column(String(20), nullable=False, index=True, comment="用户工号")
    read_at = Column(DateTime, nullable=True, comment="已读时间（NULL = 未读）")
    read_fingerprint = Column(
        String(64), nullable=True,
        comment="点击「我已阅读」时的正文指纹；管理员更新内容后指纹变化，公告会重新弹出",
    )
    muted = Column(Boolean, nullable=False, default=False, comment="勾选过「下次不再显示」")
    muted_fingerprint = Column(
        String(64), nullable=True,
        comment="勾选不再显示时的正文指纹；内容更新后指纹不一致，公告会重新弹出",
    )
    created_at = Column(DateTime, default=utc_now, comment="创建时间（UTC）")

    announcement = relationship("Announcement", back_populates="reads")
