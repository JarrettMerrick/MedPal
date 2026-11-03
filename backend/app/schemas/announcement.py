# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""系统公告接口的请求模型。"""

from pydantic import BaseModel, Field


class AnnouncementUpsertRequest(BaseModel):
    """新建 / 修改公告（仅超级管理员）。

    注意：编辑时后端**只更新标题与正文**，不会改动 published_at。
    """

    title: str = Field(..., min_length=1, max_length=200, description="公告标题")
    content: str = Field(default="", description="公告正文（富文本 HTML）")


class AnnouncementReadRequest(BaseModel):
    """「我已阅读」提交；mute=True 表示同时勾选了「下次不再显示」。"""

    mute: bool = Field(default=False, description="勾选「下次不再显示」")
