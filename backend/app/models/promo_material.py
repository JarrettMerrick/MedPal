# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""宣传物料模型：医院标准宣传物料的集中管理。

[新增 2026-10-21] 需求（品牌协作 → 宣传物料）：
- 集中管理医院标准宣传物料：宣传视频、宣传折页、宣传手册、医院 Logo、
  PPT 模板及各类医院照片等；
- **所有人员可查看与下载**；仅品牌部员工与超级管理员可新增 / 修改 / 删除；
- 物料失效后可标记为「过期物料」：
    · 过期物料展示「不可使用」标记；图片额外生成**带水印**的预览图（wm_ 前缀），
      对外只展示带水印版本；
    · 过期物料仅品牌部员工与超级管理员可下载，且下载的是**无水印原图**；
      其他人员一律拒绝下载。

与文件库（design_files）的关系：
- 两者都是「文件资产」，但定位不同：文件库面向标识设计文件的检索/版本/复用，
  宣传物料面向标准化宣传素材的分发（分类固定、弱化版本、强调可用性）；
- 因此单独建表而不是复用 DesignFile，避免为宣传物料引入分类/标签/版本的
  额外复杂度，也避免污染文件库的引用保护逻辑。
"""

from sqlalchemy import (
    Boolean, Column, DateTime, Integer, String, Text, func,
)

from app.database import Base


class PromoMaterial(Base):
    """宣传物料主表。"""

    __tablename__ = "promo_materials"

    id = Column(Integer, primary_key=True)

    title = Column(String(200), nullable=False, comment="物料名称（显示名）")
    # 固定分类：video / fold / handbook / logo / ppt / photo / other（见 service.CATEGORIES）
    category = Column(String(20), nullable=False, default="other", index=True, comment="物料分类")
    description = Column(Text, nullable=True, comment="物料说明 / 使用场景")

    # 相对 uploads 根目录的路径（如 promo/20261021_101530_ab12cd34.mp4）
    stored_path = Column(String(500), nullable=False, comment="物理文件相对路径")
    file_ext = Column(String(20), nullable=True, comment="扩展名（小写，含点）")
    file_size = Column(Integer, nullable=True, comment="文件大小（字节）")
    mime_type = Column(String(100), nullable=True, comment="MIME 类型")
    # [新增 2026-10-21] 自动识别的物料格式（image/video/pdf/ppt/word/excel/ai/psd/cdr/eps/zip/other）
    # 上传时按扩展名 + 文件头校验结果写入，前端据此展示「格式标签」。
    # 历史数据该列为空时，序列化阶段按 file_ext 兜底推断，无需数据迁移。
    file_format = Column(String(20), nullable=True, index=True, comment="物料格式（自动识别）")
    # [新增 2026-10-21] 封面图：PDF 首页 / PPTX 首页大图 / 视频首帧（前端截图上传）
    # 列表缩略图优先使用它，避免非图片物料只能显示一个格式图标。
    cover_path = Column(String(500), nullable=True, comment="封面图相对路径（cover_ 前缀）")

    # 过期物料：图片会额外生成带「不可使用」水印的预览副本（wm_ 前缀）
    is_expired = Column(Boolean, default=False, index=True, comment="是否过期物料（不可使用）")
    expired_at = Column(DateTime, nullable=True, comment="标记过期时间")
    expired_by = Column(String(20), nullable=True, comment="标记过期人工号")
    watermark_path = Column(
        String(500), nullable=True,
        comment="过期图片的水印预览副本相对路径（仅图片；无则为空）",
    )

    # [新增 2026-10-21] 隐藏物料：隐藏后除品牌部员工与超级管理员外**均不可见**
    #（列表不返回、详情/预览/下载一律 404，避免通过 ID 直接访问）
    is_hidden = Column(Boolean, default=False, index=True, comment="是否已隐藏（仅品牌部/超管可见）")
    hidden_at = Column(DateTime, nullable=True, comment="隐藏时间")
    hidden_by = Column(String(20), nullable=True, comment="隐藏操作人工号")

    # [新增 2026-10-21] 来源文件（文件管理 → 设计文件库）：
    # 从文件库「引用」创建时记录来源 ID，便于追溯；物理文件为**独立副本**，
    # 因此删除文件库源文件不影响本物料，删除本物料也不影响文件库。
    source_file_id = Column(Integer, nullable=True, index=True, comment="来源：文件管理中的文件ID")

    download_count = Column(Integer, default=0, nullable=False, comment="下载次数")

    uploader_id = Column(String(20), nullable=True, comment="上传人工号")
    uploader_name = Column(String(50), nullable=True, comment="上传人姓名")
    created_at = Column(DateTime, default=func.now(), comment="上传时间")
    updated_by = Column(String(20), nullable=True, comment="最后修改人工号")
    updated_at = Column(DateTime, default=func.now(), onupdate=func.now(), comment="最后修改时间")
