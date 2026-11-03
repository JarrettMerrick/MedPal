# Copyright (c) 2026 Jarrett Merrick Zhang (zjm20@vip.qq.com)
# Licensed under the MIT License. See LICENSE file for details.

"""系统公告接口。

[新增 2026-10-20]
- 所有登录用户：登录弹窗（最新未读）、历史列表、详情、标记已读；
- 超级管理员：发布 / 修改 / 删除任意公告（不触发提醒、不改发布时间）。

路由顺序注意：`/popup` 必须注册在 `/{announcement_id}` 之前，否则会被当作公告 ID 解析。
"""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.schemas.announcement import AnnouncementReadRequest, AnnouncementUpsertRequest
from app.services import announcement_service
from app.services.staff_change_service import is_super_admin

router = APIRouter(prefix="/api/announcements", tags=["系统公告"])


def _require_super_admin(user: User) -> None:
    if not is_super_admin(user):
        raise HTTPException(status_code=403, detail="仅超级管理员可维护系统公告")


@router.get("/popup")
def get_popup(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """登录后弹窗数据：仅返回**最新一条**公告及其是否需要弹出。"""
    announcement, should_popup = announcement_service.popup_state(db, current_user)
    return {
        "should_popup": should_popup,
        "announcement": (
            announcement_service.serialize(announcement) if announcement is not None else None
        ),
    }


@router.get("/latest")
def get_latest(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """工作台「公告栏」：最新一条公告（含正文）。

    [新增 2026-10-21] 公告栏与系统公告绑定：只展示最近一次发布的公告，
    与登录弹窗、菜单「历史公告」同一数据源，受同一个公告开关控制。
    """
    a = announcement_service.latest(db)
    return {
        "announcement": (
            announcement_service.serialize(a) if a is not None else None
        ),
    }


@router.get("")
def list_announcements(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """历史公告列表（全部用户可看；列表不带正文，减小响应体）。"""
    return {"items": announcement_service.list_announcements(db, current_user)}


@router.get("/{announcement_id}")
def get_announcement(
    announcement_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """公告详情（含正文），历史弹窗与登录弹窗共用。"""
    try:
        return announcement_service.get_announcement(db, current_user, announcement_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/{announcement_id}/read")
def mark_read(
    announcement_id: int,
    req: AnnouncementReadRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """「我已阅读」；mute=True 表示同时勾选「下次不再显示」（按正文指纹记录）。"""
    try:
        return announcement_service.mark_read(db, current_user, announcement_id, req.mute)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


# ==================== 超级管理员维护 ====================

@router.post("", status_code=201)
def create_announcement(
    req: AnnouncementUpsertRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """发布公告：写入发布时间（新发布不受"编辑不改发布时间"规则限制）。"""
    _require_super_admin(current_user)
    a = announcement_service.create_announcement(db, current_user, req.title, req.content)
    return announcement_service.to_dict_for_admin(a)


@router.put("/{announcement_id}")
def update_announcement(
    announcement_id: int,
    req: AnnouncementUpsertRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """修改公告：仅更新标题/正文，发布时间保持不变；不触发任何提醒。"""
    _require_super_admin(current_user)
    try:
        a = announcement_service.update_announcement(
            db, current_user, announcement_id, req.title, req.content,
        )
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return announcement_service.to_dict_for_admin(a)


@router.delete("/{announcement_id}")
def delete_announcement(
    announcement_id: int,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """删除公告：直接删除，不触发提醒，不影响其它公告的发布时间与版本。"""
    _require_super_admin(current_user)
    try:
        announcement_service.delete_announcement(db, announcement_id)
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return {"message": "公告已删除"}
