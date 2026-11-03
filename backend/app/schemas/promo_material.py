# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""宣传物料接口的请求模型。

[新增 2026-10-21] 上传走 multipart（文件 + 表单字段），因此只有编辑与过期标记
需要 JSON 请求体。
"""

from pydantic import BaseModel, Field


class PromoMaterialUpdateRequest(BaseModel):
    """修改物料信息（名称 / 分类 / 说明）；文件本身不在此处替换。"""

    title: str = Field(..., min_length=1, max_length=200, description="物料名称")
    category: str = Field(default="other", description="物料分类（video/fold/handbook/logo/ppt/photo/other）")
    description: str | None = Field(default=None, description="物料说明 / 使用场景")


class PromoMaterialExpireRequest(BaseModel):
    """标记 / 取消「过期物料」。"""

    expired: bool = Field(default=True, description="true = 标记过期（不可使用）；false = 取消过期")


class PromoMaterialHideRequest(BaseModel):
    """[新增 2026-10-21] 隐藏 / 取消隐藏物料（隐藏后仅品牌部与超管可见）。"""

    hidden: bool = Field(default=True, description="true = 隐藏；false = 取消隐藏")


class PromoMaterialFromLibraryRequest(BaseModel):
    """[新增 2026-10-21] 从「文件管理」引用已有文件创建宣传物料。"""

    file_id: int = Field(..., ge=1, description="文件管理中的文件 ID")
    title: str | None = Field(
        default=None, max_length=200, description="物料名称（留空则取文件管理中的使用名）",
    )
    category: str = Field(default="other", description="物料分类")
    description: str | None = Field(default=None, description="物料说明 / 使用场景")
