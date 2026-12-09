# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

from datetime import datetime
from typing import Optional
import re

from pydantic import BaseModel, field_validator


# [新增] 类别代码格式：恰好3位大写英文字母
CATEGORY_CODE_PATTERN = re.compile(r'^[A-Z]{3}$')


# ==================== 类别相关 ====================

class CategoryBase(BaseModel):
    name: str
    code: Optional[str] = None
    sort_order: int = 0


class CategoryCreate(CategoryBase):
    # [新增] 创建类别时 code 必填，且必须为3位大写英文字母
    code: str

    @field_validator('code')
    @classmethod
    def validate_code(cls, v):
        if not CATEGORY_CODE_PATTERN.match(v or ''):
            raise ValueError('类别代码必须为3位大写英文字母')
        return v


class CategoryUpdate(BaseModel):
    """[新增] 编辑制度类别：名称与代码均可改；code 若提供则校验格式"""
    name: Optional[str] = None
    code: Optional[str] = None

    @field_validator('code')
    @classmethod
    def validate_code(cls, v):
        if v is not None and not CATEGORY_CODE_PATTERN.match(v):
            raise ValueError('类别代码必须为3位大写英文字母')
        return v


class CategoryOut(CategoryBase):
    id: int
    created_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


# ==================== 制度历史 ====================

class RegulationHistoryOut(BaseModel):
    id: int
    regulation_id: int
    version: Optional[str] = None
    edited_by: Optional[str] = None
    edited_at: Optional[datetime] = None
    change_summary: Optional[str] = None

    model_config = {"from_attributes": True}


class RegulationHistoryDetailOut(RegulationHistoryOut):
    """[新增] 历史版本详情（含该版本的完整制度内容快照）"""
    content: Optional[str] = None

    model_config = {"from_attributes": True}


# ==================== 制度相关 ====================

class RegulationBase(BaseModel):
    name: str
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    version: Optional[str] = None
    content: Optional[str] = None


class RegulationFileOut(BaseModel):
    """[新增 2026-11-04] 制度关联的文件库文件（引用式，不复制）"""

    id: int
    file_id: int
    note: Optional[str] = None
    # 文件库侧快照字段，便于前端直接渲染；文件被删时为 None
    name: Optional[str] = None
    file_ext: Optional[str] = None
    file_size: Optional[int] = None
    is_deleted: Optional[bool] = None

    model_config = {"from_attributes": True}


class RegulationCreate(RegulationBase):
    # [新增 2026-11-04] 关联的制度设计文件 ID 列表（可为空）
    file_ids: Optional[list[int]] = None
    # [新增 2026-11-05] 制度来源人工号（必填）：新增后由该账号审核确认
    source_user_id: str


class RegulationUpdate(BaseModel):
    name: Optional[str] = None
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    version: Optional[str] = None
    content: Optional[str] = None
    # [新增 2026-11-04] 传数组 = 覆盖式同步关联文件；不传 = 不改动
    file_ids: Optional[list[int]] = None
    # [新增 2026-11-05] 修改制度时同样必须指定制度来源人
    source_user_id: str


class RegulationReviewIn(BaseModel):
    """[新增 2026-11-05] 制度来源人审核入参：approve 通过 / reject 驳回。"""

    decision: str
    comment: Optional[str] = None

    @field_validator('decision')
    @classmethod
    def validate_decision(cls, v):
        value = (v or '').strip().lower()
        if value not in ('approve', 'reject'):
            raise ValueError('审核结论必须为 approve 或 reject')
        return value


class RegulationOut(RegulationBase):
    id: int
    created_by: Optional[str] = None
    updated_by: Optional[str] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None
    # [新增 2026-11-05] 制度来源与审核状态
    creator_id: Optional[str] = None
    source_user_id: Optional[str] = None
    source_name: Optional[str] = None
    review_status: Optional[str] = None
    reviewed_by: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    review_comment: Optional[str] = None
    # [新增 2026-11-04] 关联文件（列表页也返回，便于显示"含 N 个文件"）
    files: list[RegulationFileOut] = []

    model_config = {"from_attributes": True}


class RegulationDetailOut(RegulationOut):
    history: list[RegulationHistoryOut] = []

    model_config = {"from_attributes": True}


class RegulationListOut(BaseModel):
    items: list[RegulationOut]
    total: int
