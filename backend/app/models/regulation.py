# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

from sqlalchemy import Column, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func

from app.database import Base


class RegulationCategory(Base):
    __tablename__ = "regulation_categories"

    id = Column(Integer, primary_key=True, autoincrement=True, comment="类别ID")
    name = Column(String(100), nullable=False, unique=True, comment="类别名称")
    # [新增] 类别代码：3位大写英文字母，唯一标识（用于制度牌编号/分类检索）
    code = Column(String(3), nullable=True, unique=True, comment="类别代码（3位大写英文字母）")
    sort_order = Column(Integer, default=0, comment="排序")
    created_at = Column(DateTime, server_default=func.now(), comment="创建时间")

    regulations = relationship("Regulation", back_populates="category_rel")


class Regulation(Base):
    __tablename__ = "regulations"

    id = Column(Integer, primary_key=True, autoincrement=True, comment="制度ID")
    name = Column(String(200), nullable=False, comment="制度名称")
    category_id = Column(Integer, ForeignKey("regulation_categories.id"), nullable=True, comment="所属类别ID")
    category_name = Column(String(100), nullable=True, comment="所属类别名称（冗余，方便查询）")
    version = Column(String(50), nullable=True, comment="制度版本")
    content = Column(Text, nullable=True, comment="制度内容")
    created_by = Column(String(20), nullable=True, comment="创建人")
    # [新增 2026-11-05] 创建人工号：created_by 存的是姓名，按人过滤可见范围必须用工号
    creator_id = Column(String(20), nullable=True, index=True, comment="创建人工号")
    updated_by = Column(String(20), nullable=True, comment="最后修改人")
    # ---- [新增 2026-11-05] 制度来源与审核发布 ----
    # 来源人是审核责任人：新增后由该账号确认，确认通过才发布、才允许修改。
    source_user_id = Column(String(20), nullable=True, index=True, comment="制度来源人工号")
    source_name = Column(String(50), nullable=True, comment="制度来源人姓名（冗余展示）")
    # 存量制度在自动补列时取默认值 approved，升级后不改变既有可见性
    review_status = Column(
        String(20), nullable=False, default="approved", server_default="approved",
        index=True, comment="审核状态：pending 待审核 / approved 已通过 / rejected 已驳回",
    )
    reviewed_by = Column(String(50), nullable=True, comment="审核人（姓名/工号）")
    reviewed_at = Column(DateTime, nullable=True, comment="审核时间")
    review_comment = Column(String(500), nullable=True, comment="审核意见（驳回原因）")
    created_at = Column(DateTime, server_default=func.now(), comment="创建时间")
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now(), comment="最后修改时间")

    category_rel = relationship("RegulationCategory", back_populates="regulations")
    history = relationship(
        "RegulationHistory",
        back_populates="regulation",
        cascade="all, delete-orphan",
        order_by="RegulationHistory.edited_at.desc()",
    )
    # [新增 2026-11-04] 关联的文件库设计文件（制度可引用文件管理里的制度设计文件）
    files = relationship(
        "RegulationFile",
        back_populates="regulation",
        cascade="all, delete-orphan",
        order_by="RegulationFile.id",
    )


class RegulationFile(Base):
    """[新增 2026-11-04] 制度 ↔ 文件库设计文件 关联表。

    业务背景：制度牌 / 制度手册的设计源文件存放在「文件管理」里，
    制度正文需要能直接引用它们。这里是**引用**而非复制（磁盘只存一份，
    文件管理里改版本，制度侧看到的就是最新版本）。
    """

    __tablename__ = "regulation_files"

    id = Column(Integer, primary_key=True, autoincrement=True, comment="关联ID")
    regulation_id = Column(
        Integer, ForeignKey("regulations.id", ondelete="CASCADE"),
        nullable=False, index=True, comment="制度ID",
    )
    file_id = Column(
        Integer, ForeignKey("design_files.id"), nullable=False, index=True,
        comment="文件库文件ID",
    )
    note = Column(String(200), nullable=True, comment="备注（如：制度牌设计源文件）")
    created_by = Column(String(20), nullable=True, comment="关联人工号")
    created_at = Column(DateTime, server_default=func.now(), comment="关联时间")

    regulation = relationship("Regulation", back_populates="files")
    # 只读引用：用于响应里带出文件库的文件名/类型/大小（不级联、不删除文件库记录）
    design_file = relationship("DesignFile", foreign_keys=[file_id], lazy="joined")

    @property
    def name(self):
        return self.design_file.name if self.design_file else None

    @property
    def file_ext(self):
        return self.design_file.file_ext if self.design_file else None

    @property
    def file_size(self):
        return self.design_file.file_size if self.design_file else None

    @property
    def is_deleted(self):
        return bool(self.design_file.is_deleted) if self.design_file else None


class RegulationHistory(Base):
    __tablename__ = "regulation_history"

    id = Column(Integer, primary_key=True, autoincrement=True, comment="历史记录ID")
    regulation_id = Column(Integer, ForeignKey("regulations.id", ondelete="CASCADE"), nullable=False, comment="制度ID")
    version = Column(String(50), nullable=True, comment="版本号（如 V01_BSM_260807）")
    content = Column(Text, nullable=True, comment="该版本制度内容快照")
    edited_by = Column(String(20), nullable=True, comment="修改人")
    edited_at = Column(DateTime, server_default=func.now(), comment="修改时间")
    change_summary = Column(Text, nullable=True, comment="修改摘要")

    regulation = relationship("Regulation", back_populates="history")
